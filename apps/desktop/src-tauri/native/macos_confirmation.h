#pragma once

typedef void (*maia_confirmation_finished)(void *context, int approved);

/*
 * Shows one confirmation sheet on `window` (an NSWindow) from the main thread.
 * Returns 1 when shown; `finished` then runs exactly once with 1 for approval
 * and 0 for cancel, timeout or window loss. Returns 0, without ever calling
 * `finished`, when the sheet cannot be shown.
 */
int maia_present_confirmation(void *window, const char *title,
                              const char *summary, const char *detail,
                              const char *approve_label,
                              unsigned int timeout_seconds, void *context,
                              maia_confirmation_finished finished);

/* Closes the confirmation sheet on `window`, which then answers 0 (declined). */
void maia_dismiss_confirmation(void *window);
