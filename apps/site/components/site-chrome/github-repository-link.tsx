import { githubRepository } from "@/lib/site-config";

const GitHubIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24">
    <path
      d="M12 .75a11.25 11.25 0 0 0-3.56 21.92c.56.1.77-.24.77-.54v-2.11c-3.13.68-3.79-1.33-3.79-1.33-.51-1.3-1.25-1.65-1.25-1.65-1.02-.7.08-.69.08-.69 1.13.08 1.72 1.16 1.72 1.16 1 1.72 2.63 1.22 3.27.93.1-.73.39-1.22.71-1.5-2.5-.28-5.13-1.25-5.13-5.56 0-1.23.44-2.23 1.16-3.02-.12-.28-.5-1.43.11-2.98 0 0 .95-.3 3.1 1.15A10.8 10.8 0 0 1 12 6.1c.96 0 1.92.13 2.82.38 2.15-1.46 3.09-1.15 3.09-1.15.62 1.55.23 2.7.12 2.98.72.79 1.15 1.79 1.15 3.02 0 4.32-2.64 5.27-5.15 5.55.4.35.76 1.04.76 2.1v3.15c0 .3.2.65.78.54A11.25 11.25 0 0 0 12 .75Z"
      fill="currentColor"
    />
  </svg>
);

const StarIcon = () => (
  <svg aria-hidden="true" fill="none" viewBox="0 0 24 24">
    <path
      d="m12 3.75 2.48 5.03 5.55.8-4.01 3.91.95 5.52L12 16.4l-4.97 2.61.95-5.52-4.01-3.91 5.55-.8L12 3.75Z"
      stroke="currentColor"
      strokeLinejoin="round"
      strokeWidth="1.5"
    />
  </svg>
);

export const GitHubRepositoryLink = () => {
  const starLabel =
    githubRepository.starCount === undefined
      ? "Star count unavailable while the repository is private"
      : `${githubRepository.starCount.toLocaleString("en-US")} GitHub stars`;
  return (
    <a
      aria-label={`GitHub. ${starLabel}.`}
      className="github-repository-link"
      href={githubRepository.url}
      rel="noreferrer noopener"
      target="_blank"
      title={starLabel}
    >
      <GitHubIcon />
      <span className="github-repository-link__label">GitHub</span>
      <span aria-hidden="true" className="github-repository-link__stars">
        <StarIcon />
        {githubRepository.starCount ?? "—"}
      </span>
    </a>
  );
};
