export const MAX_PROJECT_CONTEXT_NOTE_BODY_BYTES = 4096;
export const MAX_PROJECT_CONTEXT_NOTES_PER_PROJECT = 1024;
/**
 * The most UTF-8 bytes a Project's instructions document may hold. It equals
 * the Agent instruction cap, so the document and an Agent's instruction
 * together stay far inside one executor input.
 */
export const MAX_PROJECT_INSTRUCTIONS_BYTES = 16_384;
export const MAX_WORKSPACE_MEMBERSHIPS = 32;
