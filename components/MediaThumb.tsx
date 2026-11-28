"use client";

import { useState } from "react";

type MediaThumbProps = {
  src: string;
  alt: string;
  fallback: string;
  imgClassName: string;
  fallbackClassName?: string;
};

export default function MediaThumb({
  src,
  alt,
  fallback,
  imgClassName,
  fallbackClassName,
}: MediaThumbProps) {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return <span className={fallbackClassName}>{fallback}</span>;
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      onError={() => setFailed(true)}
      className={imgClassName}
    />
  );
}
