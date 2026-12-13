import type { Platform } from "@allardn/shared";

export interface ShowcaseAssetItem {
  id: string;
  platform: Platform;
  badge: string;
  title: string;
  subtitle: string;
  kind: "video" | "photo";
  src: string;
  poster: string;
  durationLabel: string;
  aspectNote: string;
  tiltDeg: number;
  indexLabel: string;
}

export const SHOWCASE_ITEMS: readonly ShowcaseAssetItem[] = [
  {
    id: "showcase-youtube",
    platform: "youtube",
    badge: "YOUTUBE",
    title: "Anime Cutscene Short",
    subtitle: "Vertical game reel · bilingual subs · 48s",
    kind: "video",
    src: "/showcase/youtube.mp4",
    poster: "/showcase/youtube.jpg",
    durationLabel: "00:48",
    aspectNote: "9:16 SHORTS · H.264",
    tiltDeg: -2.6,
    indexLabel: "01",
  },
  {
    id: "showcase-tiktok",
    platform: "tiktok",
    badge: "TIKTOK",
    title: "Studio Banter Clip",
    subtitle: "Square variety cut · faststart MP4 · 19s",
    kind: "video",
    src: "/showcase/tiktok.mp4",
    poster: "/showcase/tiktok.jpg",
    durationLabel: "00:19",
    aspectNote: "1:1 REEL · H.264",
    tiltDeg: 1.8,
    indexLabel: "02",
  },
  {
    id: "showcase-instagram",
    platform: "instagram",
    badge: "INSTAGRAM",
    title: "Lavender Veil Portrait",
    subtitle: "Soft-lit widescreen edit · 43s archive",
    kind: "video",
    src: "/showcase/instagram.mp4",
    poster: "/showcase/instagram.jpg",
    durationLabel: "00:43",
    aspectNote: "16:11 EDIT · H.264",
    tiltDeg: -1.5,
    indexLabel: "03",
  },
  {
    id: "showcase-x",
    platform: "x",
    badge: "X",
    title: "Blackout Studio Cut",
    subtitle: "High-contrast reaction reel · Korean subs",
    kind: "video",
    src: "/showcase/x.mp4",
    poster: "/showcase/x.jpg",
    durationLabel: "00:17",
    aspectNote: "4:5 CLIP · H.264",
    tiltDeg: 2.1,
    indexLabel: "04",
  },
  {
    id: "showcase-facebook",
    platform: "facebook",
    badge: "FACEBOOK",
    title: "Cathedral Halo Reel",
    subtitle: "Gothic fantasy widescreen capture · 13s",
    kind: "video",
    src: "/showcase/facebook.mp4",
    poster: "/showcase/facebook.jpg",
    durationLabel: "00:13",
    aspectNote: "4:3 HD · H.264",
    tiltDeg: -2.2,
    indexLabel: "05",
  },
];
