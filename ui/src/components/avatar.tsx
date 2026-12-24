"use client";

import { useEffect, useRef, useState } from "react";

function initials(name: string): string {
  const words = name
    .replace(/@.*/, "")
    .split(/[\s._-]+/)
    .filter(Boolean);
  return ((words[0]?.[0] ?? "") + (words.length > 1 ? (words.at(-1)?.[0] ?? "") : "")).toUpperCase() || "?";
}

/** The profile picture, or the initials when there is none or it fails to load. External images (e.g. Google) may refuse a referrer, so none is sent. */
export function Avatar({
  name,
  image,
  size = 32,
  className = "size-8",
}: {
  name: string;
  image?: string | null;
  size?: number;
  className?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  // Catch images that already failed before hydration attached onError.
  useEffect(() => {
    const img = imgRef.current;
    if (image && img?.complete && img.naturalWidth === 0) setFailedSrc(image);
  }, [image]);

  if (!image || failedSrc === image) return <>{initials(name)}</>;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={imgRef}
      src={image}
      alt=""
      width={size}
      height={size}
      referrerPolicy="no-referrer"
      onError={() => setFailedSrc(image)}
      className={`${className} rounded-full object-cover`}
    />
  );
}
