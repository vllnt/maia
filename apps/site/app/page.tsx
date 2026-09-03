import type { Metadata } from "next";

import { HomeFinalCta } from "@/components/home-final-cta";
import { HomeFoundation } from "@/components/home-foundation";
import { HomeHero } from "@/components/home-hero";
import { HomePrinciples } from "@/components/home-principles";
import { HomeStatus } from "@/components/home-status";
import { HomeSurfaces } from "@/components/home-surfaces";
import { homePage } from "@/lib/page-catalog";
import { createPageMetadata } from "@/lib/site-metadata";

export const metadata: Metadata = createPageMetadata({
  description: homePage.description,
  path: homePage.href,
  title: homePage.title,
});

const HomePage = () => (
  <div className="flex flex-col gap-y-24 sm:gap-y-32">
    <HomeHero />
    <HomePrinciples />
    <HomeFoundation />
    <HomeSurfaces />
    <HomeStatus />
    <HomeFinalCta />
  </div>
);

export default HomePage;
