#import <AppKit/AppKit.h>

#include "macos_folder_picker.h"

int maia_present_folder_picker(void *window_pointer,
                               unsigned int timeout_seconds, void *context,
                               maia_folder_picked finished) {
  if (![NSThread isMainThread] || window_pointer == NULL || finished == NULL ||
      timeout_seconds == 0) {
    return 0;
  }
  @autoreleasepool {
    NSWindow *window = (__bridge NSWindow *)window_pointer;
    if (window.attachedSheet != nil) {
      return 0;
    }
    // Folders alone: the panel never offers a file, and it reads no
    // file's content; the app receives the chosen folder's path.
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.canChooseFiles = NO;
    panel.canChooseDirectories = YES;
    panel.allowsMultipleSelection = NO;
    panel.canCreateDirectories = NO;
    panel.resolvesAliases = YES;
    panel.message = @"Choose the folder of a Git repository.";
    panel.prompt = @"Choose";

    __block BOOL done = NO;
    void (^finish)(const char *) = ^(const char *path) {
      if (done) {
        return;
      }
      done = YES;
      finished(context, path);
    };
    [panel beginSheetModalForWindow:window
                  completionHandler:^(NSModalResponse response) {
                    NSURL *chosen = panel.URL;
                    if (response == NSModalResponseOK && chosen != nil &&
                        chosen.isFileURL) {
                      finish(chosen.fileSystemRepresentation);
                    } else {
                      finish(NULL);
                    }
                  }];
    dispatch_after(
        dispatch_time(DISPATCH_TIME_NOW,
                      (int64_t)timeout_seconds * (int64_t)NSEC_PER_SEC),
        dispatch_get_main_queue(), ^{
          if (done) {
            return;
          }
          if (window.attachedSheet == panel) {
            [window endSheet:panel returnCode:NSModalResponseAbort];
          }
          finish(NULL);
        });
    return 1;
  }
}
