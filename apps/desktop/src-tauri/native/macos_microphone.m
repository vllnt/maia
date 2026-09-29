#import "macos_microphone.h"

#import <AVFoundation/AVFoundation.h>
#import <dispatch/dispatch.h>

int maia_macos_request_microphone(void) {
  if (@available(macOS 10.14, *)) {
    AVAuthorizationStatus status =
        [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
    if (status == AVAuthorizationStatusAuthorized) {
      return MAIA_MICROPHONE_AUTHORIZED;
    }
    if (status == AVAuthorizationStatusDenied) {
      return MAIA_MICROPHONE_DENIED;
    }
    if (status == AVAuthorizationStatusRestricted) {
      return MAIA_MICROPHONE_UNAVAILABLE;
    }
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block int result = MAIA_MICROPHONE_DENIED;
    [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio
                             completionHandler:^(BOOL granted) {
                               result = granted ? MAIA_MICROPHONE_AUTHORIZED
                                                : MAIA_MICROPHONE_DENIED;
                               dispatch_semaphore_signal(done);
                             }];
    if (dispatch_semaphore_wait(
            done, dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC)) != 0) {
      return MAIA_MICROPHONE_UNAVAILABLE;
    }
    return result;
  }
  return MAIA_MICROPHONE_UNAVAILABLE;
}
