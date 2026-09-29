import type { Metadata } from "next";

import {
  HomeFoundation,
  HomeHero,
  HomePrinciples,
  HomeStatus,
} from "@/components/home";
import { homePage } from "@/lib/catalog";
import { createPageMetadata } from "@/lib/metadata";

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
