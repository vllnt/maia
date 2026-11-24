"use client";

import { Heading } from "@vllnt/ui";

import { TopBar } from "../top-bar";

import { FollowedBody } from "./body";

/**
 * The Updates page: the top bar named for the place, then what the updater
 * says about each Node and the commands that act on it. The page's outline
 * is the app (h1, for screen readers), then its place (h2).
 */
export const UpdatesPage = () => (
  <div className="flex min-w-0 flex-1 flex-col">
    <TopBar crumbs={[{ label: "Updates" }]} />
    <main className="min-h-0 flex-1 overflow-auto p-4" id="main">
      <div className="mx-auto max-w-2xl space-y-4">
        <Heading className="sr-only" level={1}>
          Maia
        </Heading>
        <Heading level={2}>Updates</Heading>
        <FollowedBody />
      </div>
    </main>
  </div>
);
