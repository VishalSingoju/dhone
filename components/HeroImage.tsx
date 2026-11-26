"use client";

import { useState } from "react";
import { images } from "@/lib/images";

// The hero photo path is set in lib/images.ts
const HERO_SRC = images.hero;

export default function HeroImage() {
  const [failed, setFailed] = useState(false);

  if (failed || !HERO_SRC) {
    // Fallback artwork shown until a real photo is added
    return (
      <div className="relative mx-auto flex h-72 w-72 items-center justify-center rounded-full bg-mustard shadow-soft sm:h-96 sm:w-96">
        <span className="text-8xl sm:text-9xl">🍯</span>
        <span className="absolute left-2 top-10 text-5xl sm:text-6xl">🌾</span>
        <span className="absolute bottom-8 right-0 text-5xl sm:text-6xl">🥜</span>
        <span className="absolute bottom-2 left-10 text-4xl sm:text-5xl">🌿</span>
        <span className="absolute right-4 top-6 text-4xl sm:text-5xl">🍵</span>
      </div>
    );
  }

  return (
    <div className="relative mx-auto w-full max-w-md md:max-w-none">
      {/* soft mustard shape behind the photo */}
      <div className="absolute -bottom-4 -right-4 h-full w-full rounded-[2rem] bg-mustard" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={HERO_SRC}
        alt="Dhone organic products: honey, grains, spices and tea"
        onError={() => setFailed(true)}
        className="relative aspect-[5/4] w-full rounded-[2rem] object-cover shadow-soft"
        fetchPriority="high"
      />
    </div>
  );
}
