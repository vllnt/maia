#import <AVFoundation/AVFoundation.h>
#import <Foundation/Foundation.h>
#import <Speech/Speech.h>
#include <math.h>

#include "macos_dictation.h"

/*
 * One on-device SFSpeechRecognizer session at a time. Microphone buffers go
 * to the recognition request and nowhere else; the request requires
 * on-device recognition, so a Mac without the local model fails closed
 * instead of sending audio to a server. All session state lives on one
 * serial queue.
 */

static const NSTimeInterval MAIA_SILENCE_SECONDS = 2.0;
static const NSTimeInterval MAIA_FIRST_WORDS_SECONDS = 8.0;
static const NSTimeInterval MAIA_LIMIT_SECONDS = 60.0;
static const NSTimeInterval MAIA_FINAL_SECONDS = 5.0;
static const NSTimeInterval MAIA_LEVEL_SECONDS = 0.066;
static const uint64_t MAIA_TICK_NANOSECONDS = 100 * NSEC_PER_MSEC;

@interface MaiaDictationSession : NSObject
@property(nonatomic) void *context;
@property(nonatomic) maia_dictation_event event;
@property(nonatomic, copy) NSString *localeIdentifier;
@property(nonatomic, copy) NSString *audioPath;
@property(nonatomic, strong) SFSpeechRecognizer *recognizer;
@property(nonatomic, strong) SFSpeechAudioBufferRecognitionRequest *request;
@property(nonatomic, strong) SFSpeechRecognitionTask *task;
@property(nonatomic, strong) AVAudioEngine *engine;
@property(nonatomic, strong) dispatch_source_t timer;
@property(nonatomic, copy) NSString *partial;
@property(nonatomic) BOOL began;
@property(nonatomic) BOOL listening;
@property(nonatomic) BOOL done;
@property(nonatomic) NSTimeInterval startedAt;
@property(nonatomic) NSTimeInterval heardAt;
@property(nonatomic) NSTimeInterval endedAt;
@property(nonatomic) NSTimeInterval levelAt;
@end

@implementation MaiaDictationSession
@end

static MaiaDictationSession *maia_current = nil;

static dispatch_queue_t maia_queue(void) {
  static dispatch_queue_t queue;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    queue = dispatch_queue_create("dev.maia.desktop.dictation",
                                  DISPATCH_QUEUE_SERIAL);
  });
  return queue;
}

static NSTimeInterval maia_now(void) {
  return [[NSProcessInfo processInfo] systemUptime];
}

static BOOL maia_live(MaiaDictationSession *session) {
  return session != nil && session == maia_current && !session.done;
}

static void maia_emit(MaiaDictationSession *session, int kind, int code,
                      double level, NSString *text) {
  session.event(session.context, kind, code, level,
                text == nil ? NULL : text.UTF8String);
}

static void maia_stop_audio(MaiaDictationSession *session) {
  if (session.engine != nil) {
    [session.engine.inputNode removeTapOnBus:0];
    [session.engine stop];
    session.engine = nil;
  }
}

/* Ends the session with its one terminal event. */
static void maia_close(MaiaDictationSession *session, int kind, int code,
                       NSString *text) {
  if (!maia_live(session)) {
    return;
  }
  session.done = YES;
  session.listening = NO;
  maia_stop_audio(session);
  if (session.timer != nil) {
    dispatch_source_cancel(session.timer);
    session.timer = nil;
  }
  if (kind != MAIA_DICTATION_FINAL) {
    [session.task cancel];
  }
  session.task = nil;
  session.request = nil;
  maia_current = nil;
  maia_emit(session, kind, code, 0, text);
}

static void maia_fail(MaiaDictationSession *session, int code) {
  maia_close(session, MAIA_DICTATION_ERROR, code, nil);
}

/* Stops the audio; the recognizer then produces its final result. */
static void maia_end_audio(MaiaDictationSession *session, int kind) {
  if (!maia_live(session) || !session.listening) {
    return;
  }
  session.listening = NO;
  session.endedAt = maia_now();
  maia_stop_audio(session);
  [session.request endAudio];
  if (kind != 0) {
    maia_emit(session, kind, 0, 0, nil);
  }
}

static double maia_level(AVAudioPCMBuffer *buffer) {
  if (buffer.floatChannelData == NULL || buffer.frameLength == 0) {
    return 0;
  }
  const float *samples = buffer.floatChannelData[0];
  double sum = 0;
  for (AVAudioFrameCount index = 0; index < buffer.frameLength; index++) {
    sum += (double)samples[index] * (double)samples[index];
  }
  double decibels = 20 * log10(fmax(sqrt(sum / buffer.frameLength), 1e-7));
  return fmin(1, fmax(0, (decibels + 50) / 50));
}

static void maia_report_level(MaiaDictationSession *session, double level) {
  if (!maia_live(session) || !session.listening) {
    return;
  }
  NSTimeInterval now = maia_now();
  if (now - session.levelAt < MAIA_LEVEL_SECONDS) {
    return;
  }
  session.levelAt = now;
  maia_emit(session, MAIA_DICTATION_LEVEL, 0, level, nil);
}

static void maia_result(MaiaDictationSession *session, NSString *text,
                        BOOL final, BOOL failed) {
  if (!maia_live(session)) {
    return;
  }
  if (final) {
    maia_close(session, MAIA_DICTATION_FINAL, 0, text ?: @"");
    return;
  }
  if (failed) {
    // A recognizer error such as "no speech" settles with what was heard;
    // with nothing heard while listening, it fails the session.
    if (session.listening && session.partial.length == 0) {
      maia_fail(session, MAIA_DICTATION_ENGINE_UNAVAILABLE);
    } else {
      maia_close(session, MAIA_DICTATION_FINAL, 0, session.partial ?: @"");
    }
    return;
  }
  if (text.length > 0 && ![text isEqualToString:session.partial ?: @""]) {
    session.partial = text;
    session.heardAt = maia_now();
    maia_emit(session, MAIA_DICTATION_PARTIAL, 0, 0, text);
  }
}

static void maia_tick(MaiaDictationSession *session) {
  if (!maia_live(session)) {
    return;
  }
  NSTimeInterval now = maia_now();
  if (session.listening) {
    BOOL heard = session.partial.length > 0;
    NSTimeInterval quiet = now - (heard ? session.heardAt : session.startedAt);
    if (now - session.startedAt >= MAIA_LIMIT_SECONDS) {
      maia_end_audio(session, MAIA_DICTATION_ENDED_LIMIT);
    } else if (quiet >= (heard ? MAIA_SILENCE_SECONDS
                               : MAIA_FIRST_WORDS_SECONDS)) {
      maia_end_audio(session, MAIA_DICTATION_ENDED_SILENCE);
    }
  } else if (now - session.endedAt >= MAIA_FINAL_SECONDS) {
    // The recognizer never settled: stop it and keep what was heard.
    [session.task cancel];
    maia_close(session, MAIA_DICTATION_FINAL, 0, session.partial ?: @"");
  }
}

static void maia_start_timer(MaiaDictationSession *session) {
  dispatch_source_t timer =
      dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, maia_queue());
  __weak MaiaDictationSession *weak = session;
  dispatch_source_set_event_handler(timer, ^{
    maia_tick(weak);
  });
  dispatch_source_set_timer(
      timer, dispatch_time(DISPATCH_TIME_NOW, (int64_t)MAIA_TICK_NANOSECONDS),
      MAIA_TICK_NANOSECONDS, MAIA_TICK_NANOSECONDS / 10);
  session.timer = timer;
  dispatch_resume(timer);
}

static BOOL maia_start_microphone(MaiaDictationSession *session) {
  AVAudioEngine *engine = [[AVAudioEngine alloc] init];
  AVAudioInputNode *input = engine.inputNode;
  AVAudioFormat *format = [input outputFormatForBus:0];
  if (format.sampleRate <= 0 || format.channelCount == 0) {
    return NO;
  }
  SFSpeechAudioBufferRecognitionRequest *request = session.request;
  __weak MaiaDictationSession *weak = session;
  [input installTapOnBus:0
              bufferSize:1024
                  format:format
                   block:^(AVAudioPCMBuffer *buffer, AVAudioTime *when) {
                     [request appendAudioPCMBuffer:buffer];
                     double level = maia_level(buffer);
                     dispatch_async(maia_queue(), ^{
                       maia_report_level(weak, level);
                     });
                   }];
  [engine prepare];
  NSError *error = nil;
  if (![engine startAndReturnError:&error]) {
    [input removeTapOnBus:0];
    return NO;
  }
  session.engine = engine;
  return YES;
}

#ifdef MAIA_DICTATION_FIXTURE
static BOOL maia_start_file(MaiaDictationSession *session) {
  NSError *error = nil;
  AVAudioFile *file = [[AVAudioFile alloc]
      initForReading:[NSURL fileURLWithPath:session.audioPath]
               error:&error];
  if (file == nil) {
    return NO;
  }
  SFSpeechAudioBufferRecognitionRequest *request = session.request;
  __weak MaiaDictationSession *weak = session;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    AVAudioFormat *format = file.processingFormat;
    AVAudioFrameCount chunk = (AVAudioFrameCount)(format.sampleRate / 10);
    while (file.framePosition < file.length) {
      AVAudioPCMBuffer *buffer =
          [[AVAudioPCMBuffer alloc] initWithPCMFormat:format
                                        frameCapacity:chunk];
      if (![file readIntoBuffer:buffer error:nil] || buffer.frameLength == 0) {
        break;
      }
      [request appendAudioPCMBuffer:buffer];
      double level = maia_level(buffer);
      dispatch_async(maia_queue(), ^{
        maia_report_level(weak, level);
      });
      usleep((useconds_t)(1e6 * buffer.frameLength / format.sampleRate));
    }
    dispatch_async(maia_queue(), ^{
      maia_end_audio(weak, MAIA_DICTATION_ENDED_SILENCE);
    });
  });
  return YES;
}
#endif

static void maia_begin(MaiaDictationSession *session) {
  if (!maia_live(session)) {
    return;
  }
  SFSpeechRecognizer *recognizer =
      session.localeIdentifier == nil
          ? [[SFSpeechRecognizer alloc] init]
          : [[SFSpeechRecognizer alloc]
                initWithLocale:[NSLocale localeWithLocaleIdentifier:
                                             session.localeIdentifier]];
  if (recognizer == nil || !recognizer.supportsOnDeviceRecognition) {
    maia_fail(session, MAIA_DICTATION_LANGUAGE_UNSUPPORTED);
    return;
  }
  if (!recognizer.isAvailable) {
    maia_fail(session, MAIA_DICTATION_ENGINE_UNAVAILABLE);
    return;
  }
  NSOperationQueue *results = [[NSOperationQueue alloc] init];
  results.maxConcurrentOperationCount = 1;
  recognizer.queue = results;
  SFSpeechAudioBufferRecognitionRequest *request =
      [[SFSpeechAudioBufferRecognitionRequest alloc] init];
  request.requiresOnDeviceRecognition = YES;
  request.shouldReportPartialResults = YES;
  request.taskHint = SFSpeechRecognitionTaskHintDictation;
  // A selector check, not @available: that needs a compiler runtime helper
  // the release link does not include. Punctuation arrived in macOS 13.
  if ([request respondsToSelector:@selector(setAddsPunctuation:)]) {
    [request setValue:@YES forKey:@"addsPunctuation"];
  }
  session.recognizer = recognizer;
  session.request = request;

  BOOL started = NO;
#ifdef MAIA_DICTATION_FIXTURE
  started = session.audioPath != nil ? maia_start_file(session)
                                     : maia_start_microphone(session);
#else
  started = maia_start_microphone(session);
#endif
  if (!started) {
    maia_fail(session, MAIA_DICTATION_NO_MICROPHONE);
    return;
  }
  session.began = YES;
  session.listening = YES;
  session.startedAt = maia_now();
  __weak MaiaDictationSession *weak = session;
  session.task = [recognizer
      recognitionTaskWithRequest:request
                   resultHandler:^(SFSpeechRecognitionResult *result,
                                   NSError *error) {
                     NSString *text =
                         result.bestTranscription.formattedString;
                     BOOL final = result.isFinal;
                     BOOL failed = error != nil;
                     dispatch_async(maia_queue(), ^{
                       maia_result(weak, text, final, failed);
                     });
                   }];
  maia_start_timer(session);
}

static void maia_authorize_microphone(MaiaDictationSession *session) {
  if (!maia_live(session)) {
    return;
  }
  if (session.audioPath != nil) {
    maia_begin(session);
    return;
  }
  AVAuthorizationStatus status =
      [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
  if (status == AVAuthorizationStatusAuthorized) {
    maia_begin(session);
    return;
  }
  if (status != AVAuthorizationStatusNotDetermined) {
    maia_fail(session, MAIA_DICTATION_PERMISSION_DENIED);
    return;
  }
  __weak MaiaDictationSession *weak = session;
  [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio
                           completionHandler:^(BOOL granted) {
                             dispatch_async(maia_queue(), ^{
                               if (granted) {
                                 maia_begin(weak);
                               } else {
                                 maia_fail(weak,
                                           MAIA_DICTATION_PERMISSION_DENIED);
                               }
                             });
                           }];
}

static BOOL maia_declares(NSString *key) {
  return [[NSBundle mainBundle] objectForInfoDictionaryKey:key] != nil;
}

static void maia_authorize(MaiaDictationSession *session) {
  // macOS ends a process that asks for access without the usage strings.
  if (!maia_declares(@"NSSpeechRecognitionUsageDescription") ||
      (session.audioPath == nil &&
       !maia_declares(@"NSMicrophoneUsageDescription"))) {
    maia_fail(session, MAIA_DICTATION_ENGINE_UNAVAILABLE);
    return;
  }
  SFSpeechRecognizerAuthorizationStatus status =
      [SFSpeechRecognizer authorizationStatus];
  if (status == SFSpeechRecognizerAuthorizationStatusAuthorized) {
    maia_authorize_microphone(session);
    return;
  }
  if (status != SFSpeechRecognizerAuthorizationStatusNotDetermined) {
    maia_fail(session, MAIA_DICTATION_PERMISSION_DENIED);
    return;
  }
  __weak MaiaDictationSession *weak = session;
  [SFSpeechRecognizer
      requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus granted) {
        dispatch_async(maia_queue(), ^{
          if (granted == SFSpeechRecognizerAuthorizationStatusAuthorized) {
            maia_authorize_microphone(weak);
          } else {
            maia_fail(weak, MAIA_DICTATION_PERMISSION_DENIED);
          }
        });
      }];
}

static int maia_open(const char *locale, const char *path, void *context,
                     maia_dictation_event event) {
  if (event == NULL) {
    return 0;
  }
  NSString *identifier =
      locale == NULL ? nil : [NSString stringWithUTF8String:locale];
  NSString *audio = path == NULL ? nil : [NSString stringWithUTF8String:path];
  __block int opened = 0;
  dispatch_sync(maia_queue(), ^{
    if (maia_current != nil) {
      return;
    }
    MaiaDictationSession *session = [[MaiaDictationSession alloc] init];
    session.context = context;
    session.event = event;
    session.localeIdentifier = identifier;
    session.audioPath = audio;
    maia_current = session;
    opened = 1;
    maia_authorize(session);
  });
  return opened;
}

int maia_dictation_start(const char *locale, void *context,
                         maia_dictation_event event) {
  return maia_open(locale, NULL, context, event);
}

#ifdef MAIA_DICTATION_FIXTURE
int maia_dictation_start_file(const char *locale, const char *path,
                              void *context, maia_dictation_event event) {
  return path == NULL ? 0 : maia_open(locale, path, context, event);
}
#endif

void maia_dictation_finish(void) {
  dispatch_sync(maia_queue(), ^{
    MaiaDictationSession *session = maia_current;
    // Before the microphone opened, such as during a permission prompt,
    // there is nothing to transcribe.
    if (session != nil && !session.began) {
      maia_close(session, MAIA_DICTATION_FINAL, 0, @"");
    } else {
      maia_end_audio(session, 0);
    }
  });
}

void maia_dictation_cancel(void) {
  dispatch_sync(maia_queue(), ^{
    maia_close(maia_current, MAIA_DICTATION_CANCELLED, 0, nil);
  });
}
