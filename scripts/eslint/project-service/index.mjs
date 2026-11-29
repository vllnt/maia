/**
 * Keeps typescript-eslint on its project service alone. On the command line
 * and in CI, version 8.73.0 infers a "single run" and lints from one whole
 * program per tsconfig; a file that program cannot serve, such as one that
 * starts with `#!`, then opens the project service too, so two programs hold
 * the project. Peak lint heap with the inference on and off: Node 4.5 GB and
 * 3.4 GB, web 2.4 GB and 1.3 GB, client 1.4 GB and 0.5 GB.
 */
export const projectServiceOnly = {
  languageOptions: {
    parserOptions: { disallowAutomaticSingleRunInference: true },
  },
};
