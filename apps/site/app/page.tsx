import type { Metadata } from "next";

import { HomeFoundation } from "@/components/home-foundation";
import { HomeHero } from "@/components/home-hero";
import { HomePrinciples } from "@/components/home-principles";
import { HomeStatus } from "@/components/home-status";
import { homePage } from "@/lib/page-catalog";
import { createPageMetadata } from "@/lib/site-metadata";

export const metadata: Metadata = createPageMetadata({
  description: homePage.description,
  path: homePage.href,
  title: homePage.title,
});

const HomePage = () => (
  <div className="home-page">
    <HomeHero />
    <HomePrinciples />
    <HomeFoundation />
    <HomeStatus />
  </div>
);

export default HomePage;
