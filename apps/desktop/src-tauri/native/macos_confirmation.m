#import <AppKit/AppKit.h>

#include "macos_confirmation.h"

static NSString *maia_string(const char *value) {
  return value == NULL ? nil : [NSString stringWithUTF8String:value];
}

static NSScrollView *maia_detail_view(NSString *detail) {
  NSScrollView *scroll =
      [[NSScrollView alloc] initWithFrame:NSMakeRect(0, 0, 560, 240)];
  scroll.hasVerticalScroller = YES;
  scroll.borderType = NSBezelBorder;
  NSTextView *text =
      [[NSTextView alloc] initWithFrame:scroll.contentView.bounds];
  text.editable = NO;
  text.selectable = YES;
  text.richText = NO;
  text.autoresizingMask = NSViewWidthSizable;
  text.font = [NSFont monospacedSystemFontOfSize:11
                                          weight:NSFontWeightRegular];
  text.string = detail;
  scroll.documentView = text;
  return scroll;
}

static const int64_t MAIA_APPROVE_DELAY_MILLISECONDS = 750;

void maia_dismiss_confirmation(void *window_pointer) {
  if (![NSThread isMainThread] || window_pointer == NULL) {
    return;
  }
  NSWindow *window = (__bridge NSWindow *)window_pointer;
  if (window.attachedSheet != nil) {
    [window endSheet:window.attachedSheet returnCode:NSModalResponseAbort];
  }
}

int maia_present_confirmation(void *window_pointer, const char *title,
                              const char *summary, const char *detail,
                              const char *approve_label,
                              unsigned int timeout_seconds, void *context,
                              maia_confirmation_finished finished) {
  if (![NSThread isMainThread] || window_pointer == NULL || finished == NULL ||
      timeout_seconds == 0) {
    return 0;
  }
  @autoreleasepool {
    NSWindow *window = (__bridge NSWindow *)window_pointer;
    NSString *title_text = maia_string(title);
    NSString *summary_text = maia_string(summary);
    NSString *detail_text = maia_string(detail);
    NSString *approve_text = maia_string(approve_label);
    if (title_text == nil || summary_text == nil || detail_text == nil ||
        approve_text == nil || window.attachedSheet != nil) {
      return 0;
    }
    NSAlert *alert = [[NSAlert alloc] init];
    alert.alertStyle = NSAlertStyleWarning;
    alert.messageText = title_text;
    alert.informativeText = summary_text;
    alert.accessoryView = maia_detail_view(detail_text);
    // Cancel is first, so a stray Return never approves; Escape cancels.
    // Approve has no key equivalent and starts disabled, so only a deliberate
    // click after the sheet is visible approves.
    NSButton *cancel = [alert addButtonWithTitle:@"Cancel"];
    cancel.keyEquivalent = @"\033";
    NSButton *approve = [alert addButtonWithTitle:approve_text];
    approve.keyEquivalent = @"";
    approve.enabled = NO;

    __block BOOL done = NO;
    void (^finish)(int) = ^(int approved) {
      if (done) {
        return;
      }
      done = YES;
      finished(context, approved);
    };
    [alert beginSheetModalForWindow:window
                  completionHandler:^(NSModalResponse response) {
                    finish(response == NSAlertSecondButtonReturn ? 1 : 0);
                  }];
    NSWindow *sheet = alert.window;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,
                                 (int64_t)MAIA_APPROVE_DELAY_MILLISECONDS *
                                     (int64_t)NSEC_PER_MSEC),
                   dispatch_get_main_queue(), ^{
                     if (!done) {
                       approve.enabled = YES;
                     }
                   });
    dispatch_after(
        dispatch_time(DISPATCH_TIME_NOW,
                      (int64_t)timeout_seconds * (int64_t)NSEC_PER_SEC),
        dispatch_get_main_queue(), ^{
          if (done) {
            return;
          }
          if (window.attachedSheet == sheet) {
            [window endSheet:sheet returnCode:NSModalResponseAbort];
          }
          finish(0);
        });
    return 1;
  }
}
