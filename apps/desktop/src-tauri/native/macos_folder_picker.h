#pragma once

typedef void (*maia_folder_picked)(void *context, const char *path);

/*
 * Shows one folder chooser sheet on `window` (an NSWindow) from the main
 * thread. Returns 1 when shown; `finished` then runs exactly once with the
 * chosen folder's absolute path, or NULL for cancel, timeout or window loss.
 * Returns 0, without ever calling `finished`, when the sheet cannot be shown,
 * also while another sheet is attached to the window.
 */
int maia_present_folder_picker(void *window, unsigned int timeout_seconds,
                               void *context, maia_folder_picked finished);
