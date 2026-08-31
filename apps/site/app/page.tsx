import { HomeFoundation } from "@/components/home-foundation";
import { HomeHero } from "@/components/home-hero";
import { HomeStatus } from "@/components/home-status";
import { HomeSurfaces } from "@/components/home-surfaces";

const HomePage = () => (
  <div className="flex flex-col gap-y-16">
    <HomeHero />
    <HomeFoundation />
    <HomeSurfaces />
    <HomeStatus />
  </div>
);

export default HomePage;
