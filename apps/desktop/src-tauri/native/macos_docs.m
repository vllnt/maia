#import "macos_docs.h"

#import <AppKit/AppKit.h>

void maia_macos_open_docs(void) {
  NSURL *docs = [NSURL URLWithString:@"https://maia-os.vllnt.com/en/docs"];
  if (docs != nil) {
    [[NSWorkspace sharedWorkspace] openURL:docs];
  }
}
