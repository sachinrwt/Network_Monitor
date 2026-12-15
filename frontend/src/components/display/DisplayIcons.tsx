import React from "react";
import {
  FileUp,
  Globe,
  HelpCircle,
  Laptop,
  Lock,
  Monitor,
  Network,
  Printer,
  Router,
  Server,
  Shield,
  Smartphone,
  Stethoscope,
  Tablet,
  Terminal,
  Tv,
  Zap,
} from "lucide-react";
import eyesmartEmrLogo from "@/assets/eyesmart-emr.png";
import type { PublicDeviceType } from "@/types/display";

type AppBrandKey =
  | "eyesmart_emr"
  | "youtube"
  | "gmail"
  | "google_play"
  | "google"
  | "teams"
  | "microsoft_365"
  | "windows_update"
  | "whatsapp"
  | "instagram"
  | "facebook"
  | "snapchat"
  | "pinterest"
  | "netflix"
  | "amazon_video"
  | "zoom"
  | "apple"
  | "chatgpt"
  | "github"
  | "docker"
  | "adobe"
  | "dicom_pacs"
  | "tls"
  | "quic"
  | "smb"
  | "file_transfer"
  | "ssh"
  | "dns"
  | "http"
  | "unknown";

const APP_ICON_CACHE = new Map<string, AppBrandKey>();

export function resolveAppBrandKey(appName: string): AppBrandKey {
  const normalized = String(appName || "").trim().toLowerCase();
  const cached = APP_ICON_CACHE.get(normalized);
  if (cached) return cached;

  let resolved: AppBrandKey = "unknown";
  if (!normalized || normalized === "unknown" || normalized === "unknown / unclassified" || /^app #\d+/.test(normalized)) {
    resolved = "unknown";
  } else if (normalized.includes("eyesmart") || normalized.includes("sceh.eyesmartemr.in")) {
    resolved = "eyesmart_emr";
  } else if (normalized.includes("dicom") || normalized.includes("pacs")) {
    resolved = "dicom_pacs";
  } else if (normalized.includes("youtube")) {
    resolved = "youtube";
  } else if (normalized.includes("gmail")) {
    resolved = "gmail";
  } else if (normalized.includes("google play")) {
    resolved = "google_play";
  } else if (normalized.includes("google")) {
    resolved = "google";
  } else if (normalized.includes("teams")) {
    resolved = "teams";
  } else if (normalized.includes("windows update") || normalized.includes("microsoft update")) {
    resolved = "windows_update";
  } else if (normalized.includes("microsoft") || normalized.includes("office") || normalized.includes("outlook")) {
    resolved = "microsoft_365";
  } else if (normalized.includes("whatsapp")) {
    resolved = "whatsapp";
  } else if (normalized.includes("instagram")) {
    resolved = "instagram";
  } else if (normalized.includes("facebook")) {
    resolved = "facebook";
  } else if (normalized.includes("snapchat")) {
    resolved = "snapchat";
  } else if (normalized.includes("pinterest")) {
    resolved = "pinterest";
  } else if (normalized.includes("netflix")) {
    resolved = "netflix";
  } else if (normalized.includes("amazon video") || normalized.includes("prime video")) {
    resolved = "amazon_video";
  } else if (normalized.includes("zoom")) {
    resolved = "zoom";
  } else if (normalized.includes("apple") || normalized.includes("itunes") || normalized.includes("app store")) {
    resolved = "apple";
  } else if (normalized.includes("chatgpt") || normalized.includes("openai")) {
    resolved = "chatgpt";
  } else if (normalized.includes("github")) {
    resolved = "github";
  } else if (normalized.includes("docker")) {
    resolved = "docker";
  } else if (normalized.includes("adobe")) {
    resolved = "adobe";
  } else if (normalized.includes("ssl/tls") || normalized === "tls") {
    resolved = "tls";
  } else if (normalized === "quic") {
    resolved = "quic";
  } else if (normalized.startsWith("smb")) {
    resolved = "smb";
  } else if (normalized.includes("file transfer")) {
    resolved = "file_transfer";
  } else if (normalized.includes("ssh")) {
    resolved = "ssh";
  } else if (normalized === "dns") {
    resolved = "dns";
  } else if (normalized === "http" || normalized === "https") {
    resolved = "http";
  }

  APP_ICON_CACHE.set(normalized, resolved);
  return resolved;
}

export const AppBrandIcon = React.memo(function AppBrandIcon({
  appName,
  isLightTheme = false,
  sizeClass = "h-7 w-7",
}: {
  appName: string;
  isLightTheme?: boolean;
  sizeClass?: string;
}) {
  const brand = resolveAppBrandKey(appName);
  const frameClass =
    `inline-flex ${sizeClass} shrink-0 items-center justify-center rounded-md overflow-hidden border`;
  const neutralBorder = isLightTheme
    ? "border-slate-200 bg-slate-50 text-slate-600"
    : "border-slate-700/80 bg-slate-800/90 text-slate-300";

  if (brand === "eyesmart_emr") {
    return (
      <span
        data-app-icon="eyesmart_emr"
        className={`${frameClass} border-blue-400/40 bg-white p-0.5 shadow-sm`}
      >
        <img
          src={eyesmartEmrLogo}
          alt=""
          className="h-full w-full object-contain"
          loading="eager"
          decoding="async"
        />
      </span>
    );
  }

  if (brand === "youtube") {
    return (
      <span data-app-icon="youtube" className={`${frameClass} border-red-500/40 bg-[#FF0000] text-white`}>
        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current" aria-hidden="true">
          <path d="M9.5 7.5v9l8-4.5-8-4.5z" />
        </svg>
      </span>
    );
  }

  if (brand === "whatsapp") {
    return (
      <span data-app-icon="whatsapp" className={`${frameClass} border-emerald-500/40 bg-[#25D366] text-white`}>
        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current" aria-hidden="true">
          <path d="M12 3a8.8 8.8 0 0 0-7.6 13.2L3 21l5-1.3A8.8 8.8 0 1 0 12 3zm4.8 12.2c-.2.6-1.1 1-1.6 1.1-.4.1-1 .1-1.7-.1a10 10 0 0 1-4.8-4.2c-.4-.6-.9-1.6-.9-2.4 0-.7.4-1.2.7-1.4.2-.2.5-.2.7-.2h.5c.2 0 .4 0 .5.4l.7 1.7c.1.2.1.4 0 .6l-.3.5c-.1.1-.3.3-.1.6.2.3.8 1.3 1.7 2 .9.8 1.7 1 2 1.2.2.1.5 0 .6-.2l.7-.8c.2-.2.4-.2.6-.1l1.6.8c.2.1.4.2.4.4 0 .2 0 .5-.2.7z" />
        </svg>
      </span>
    );
  }

  if (brand === "instagram") {
    return (
      <span
        data-app-icon="instagram"
        className={`${frameClass} border-pink-500/40 bg-gradient-to-tr from-[#F58529] via-[#DD2A7B] to-[#8134AF] text-white`}
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-none stroke-current" strokeWidth="2.1" aria-hidden="true">
          <rect x="4" y="4" width="16" height="16" rx="4.5" />
          <circle cx="12" cy="12" r="3.5" />
          <circle cx="17" cy="7" r="1" className="fill-current stroke-none" />
        </svg>
      </span>
    );
  }

  if (brand === "facebook") {
    return (
      <span data-app-icon="facebook" className={`${frameClass} border-blue-500/40 bg-[#1877F2] text-white`}>
        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current" aria-hidden="true">
          <path d="M13.6 20v-7.2h2.4l.4-2.8h-2.8V8.2c0-.8.2-1.4 1.4-1.4h1.5V4.3c-.3 0-1.2-.1-2.2-.1-2.2 0-3.7 1.3-3.7 3.8v2H8v2.8h2.6V20h3z" />
        </svg>
      </span>
    );
  }

  if (brand === "snapchat") {
    return (
      <span data-app-icon="snapchat" className={`${frameClass} border-amber-400/60 bg-[#FFFC00] text-slate-900`}>
        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-none stroke-current" strokeWidth="1.9" aria-hidden="true">
          <path d="M12 4.5c-2.6 0-4.3 1.9-4.3 4.5v2c-.6.2-1.2.4-1.2.9 0 .4.5.6 1 .7-.2 1.3-1.4 2.5-2.6 3 .6.5 1.7.7 2.5.8.3.9 1.1 1.6 2.1 1.6.8 0 1.4-.5 2.5-.5s1.7.5 2.5.5c1 0 1.8-.7 2.1-1.6.8-.1 1.9-.3 2.5-.8-1.2-.5-2.4-1.7-2.6-3 .5-.1 1-.3 1-.7 0-.5-.6-.7-1.2-.9V9c0-2.6-1.7-4.5-4.3-4.5z" />
        </svg>
      </span>
    );
  }

  if (brand === "pinterest") {
    return (
      <span data-app-icon="pinterest" className={`${frameClass} border-rose-500/40 bg-[#E60023] text-white`}>
        <span className="text-sm font-extrabold leading-none" aria-hidden="true">P</span>
      </span>
    );
  }

  if (brand === "netflix") {
    return (
      <span data-app-icon="netflix" className={`${frameClass} border-red-600/50 bg-[#141414] text-[#E50914]`}>
        <span className="text-sm font-black tracking-tight leading-none" aria-hidden="true">N</span>
      </span>
    );
  }

  if (brand === "amazon_video") {
    return (
      <span data-app-icon="amazon_video" className={`${frameClass} border-sky-500/40 bg-[#00A8E1] text-white`}>
        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current" aria-hidden="true">
          <path d="M8 7v10l9-5-9-5z" />
        </svg>
      </span>
    );
  }

  if (brand === "zoom") {
    return (
      <span data-app-icon="zoom" className={`${frameClass} border-blue-400/40 bg-[#0B5CFF] text-white`}>
        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current" aria-hidden="true">
          <rect x="4" y="7.5" width="11" height="9" rx="2" />
          <path d="M16 10.2l4-2.4v8.4l-4-2.4v-3.6z" />
        </svg>
      </span>
    );
  }

  if (brand === "teams") {
    return (
      <span data-app-icon="teams" className={`${frameClass} border-indigo-400/40 bg-[#5059C9] text-white`}>
        <span className="text-xs font-extrabold leading-none" aria-hidden="true">T</span>
      </span>
    );
  }

  if (brand === "microsoft_365" || brand === "windows_update") {
    return (
      <span
        data-app-icon={brand}
        className={`${frameClass} ${
          brand === "windows_update"
            ? "border-sky-400/40 bg-[#0078D4] text-white"
            : "border-orange-400/40 bg-[#D83B01] text-white"
        }`}
      >
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 fill-current" aria-hidden="true">
          <path d="M3 4h8v7.5H3V4zm9.5 0H21v7.5h-8.5V4zM3 12.5h8V20H3v-7.5zm9.5 0H21V20h-8.5v-7.5z" />
        </svg>
      </span>
    );
  }

  if (brand === "gmail") {
    return (
      <span data-app-icon="gmail" className={`${frameClass} border-red-400/40 bg-white text-[#EA4335]`}>
        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-none stroke-current" strokeWidth="2.2" aria-hidden="true">
          <rect x="3.5" y="6" width="17" height="12" rx="2" />
          <path d="M4 7l8 6 8-6" />
        </svg>
      </span>
    );
  }

  if (brand === "google_play") {
    return (
      <span data-app-icon="google_play" className={`${frameClass} border-emerald-400/40 bg-white text-[#01875F]`}>
        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current" aria-hidden="true">
          <path d="M6 4.5l12.5 7.5L6 19.5V4.5z" />
        </svg>
      </span>
    );
  }

  if (brand === "google") {
    return (
      <span data-app-icon="google" className={`${frameClass} border-slate-300 bg-white`}>
        <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
          <path fill="#4285F4" d="M21 12.2c0-.7-.1-1.3-.2-1.9H12v3.7h5c-.2 1.2-.9 2.2-1.9 2.9v2.4h3.1c1.8-1.7 2.8-4.2 2.8-7.1z" />
          <path fill="#34A853" d="M12 21.3c2.5 0 4.7-.8 6.2-2.3l-3.1-2.4c-.8.6-1.9.9-3.1.9-2.4 0-4.4-1.6-5.2-3.8H3.6v2.5A9.3 9.3 0 0 0 12 21.3z" />
          <path fill="#FBBC05" d="M6.8 13.7A5.6 5.6 0 0 1 6.5 12c0-.6.1-1.2.3-1.7V7.8H3.6A9.3 9.3 0 0 0 2.7 12c0 1.5.4 2.9.9 4.2l3.2-2.5z" />
          <path fill="#EA4335" d="M12 6.5c1.4 0 2.6.5 3.6 1.4l2.7-2.7C16.7 3.7 14.5 2.7 12 2.7A9.3 9.3 0 0 0 3.6 7.8l3.2 2.5C7.6 8.1 9.6 6.5 12 6.5z" />
        </svg>
      </span>
    );
  }

  if (brand === "apple") {
    return (
      <span data-app-icon="apple" className={`${frameClass} ${neutralBorder}`}>
        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current" aria-hidden="true">
          <path d="M15.4 12.6c0-2 1.6-3 1.7-3.1-.9-1.4-2.4-1.6-2.9-1.6-1.2-.1-2.4.7-3 .7-.6 0-1.6-.7-2.6-.7-1.3 0-2.6.8-3.3 2-1.4 2.5-.4 6.1 1 8.1.7 1 1.5 2.1 2.5 2 1-.1 1.4-.7 2.6-.7s1.5.7 2.6.7c1.1 0 1.8-1 2.4-2 .8-1.1 1.1-2.2 1.1-2.3 0 0-2.1-.8-2.1-3.1zM13.5 6.4c.6-.7 1-1.6.9-2.6-.8 0-1.8.6-2.4 1.2-.5.6-1 1.6-.9 2.5.9.1 1.8-.4 2.4-1.1z" />
        </svg>
      </span>
    );
  }

  if (brand === "chatgpt") {
    return (
      <span data-app-icon="chatgpt" className={`${frameClass} border-emerald-500/40 bg-[#10A37F] text-white`}>
        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-none stroke-current" strokeWidth="1.9" aria-hidden="true">
          <circle cx="12" cy="12" r="5" />
          <path d="M12 3.5v4M12 16.5v4M4.6 7.8l3.5 2M15.9 14.2l3.5 2M19.4 7.8l-3.5 2M8.1 14.2l-3.5 2" />
        </svg>
      </span>
    );
  }

  if (brand === "github") {
    return (
      <span
        data-app-icon="github"
        className={`${frameClass} ${
          isLightTheme
            ? "border-slate-300 bg-[#24292F] text-white"
            : "border-slate-600 bg-slate-100 text-[#24292F]"
        }`}
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current" aria-hidden="true">
          <path d="M12 2.5a9.5 9.5 0 0 0-3 18.5c.5.1.7-.2.7-.5v-1.8c-2.8.6-3.4-1.3-3.4-1.3-.5-1.1-1.1-1.4-1.1-1.4-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.4 1.1 3 .8.1-.6.3-1.1.6-1.3-2.2-.2-4.6-1.1-4.6-4.9 0-1.1.4-2 1-2.7-.1-.2-.4-1.2.1-2.6 0 0 .8-.3 2.7 1a9.4 9.4 0 0 1 4.9 0c1.9-1.3 2.7-1 2.7-1 .5 1.4.2 2.4.1 2.6.6.7 1 1.6 1 2.7 0 3.8-2.4 4.7-4.6 4.9.4.3.7.9.7 1.9v2.8c0 .3.2.6.7.5A9.5 9.5 0 0 0 12 2.5z" />
        </svg>
      </span>
    );
  }

  if (brand === "docker") {
    return (
      <span data-app-icon="docker" className={`${frameClass} border-sky-400/40 bg-[#2496ED] text-white`}>
        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current" aria-hidden="true">
          <path d="M4 13h14.5c.8 0 1.4-.6 1.8-1.2-.5-.4-1.3-.5-1.9-.2-.1-.9-.7-1.6-1.4-2-.4.5-.7 1.2-.6 1.9-.3.1-.7.2-1 .2H4v1.3zm2.5-3.8H9v2H6.5v-2zm3 0H12v2H9.5v-2zm3 0H15v2h-2.5v-2zm-3-2.5H12v2H9.5v-2z" />
        </svg>
      </span>
    );
  }

  if (brand === "adobe") {
    return (
      <span data-app-icon="adobe" className={`${frameClass} border-red-500/40 bg-[#EB1000] text-white`}>
        <span className="text-xs font-black leading-none" aria-hidden="true">A</span>
      </span>
    );
  }

  if (brand === "dicom_pacs") {
    return (
      <span data-app-icon="dicom_pacs" className={`${frameClass} border-cyan-500/40 bg-cyan-500/15 text-cyan-400`}>
        <Stethoscope className="h-4 w-4" aria-hidden="true" />
      </span>
    );
  }

  if (brand === "tls") {
    return (
      <span data-app-icon="tls" className={`${frameClass} ${neutralBorder}`}>
        <Lock className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    );
  }

  if (brand === "quic") {
    return (
      <span data-app-icon="quic" className={`${frameClass} ${neutralBorder}`}>
        <Zap className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    );
  }

  if (brand === "smb") {
    return (
      <span data-app-icon="smb" className={`${frameClass} ${neutralBorder}`}>
        <Server className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    );
  }

  if (brand === "file_transfer") {
    return (
      <span data-app-icon="file_transfer" className={`${frameClass} ${neutralBorder}`}>
        <FileUp className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    );
  }

  if (brand === "ssh") {
    return (
      <span data-app-icon="ssh" className={`${frameClass} ${neutralBorder}`}>
        <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    );
  }

  if (brand === "dns") {
    return (
      <span data-app-icon="dns" className={`${frameClass} ${neutralBorder}`}>
        <Shield className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    );
  }

  if (brand === "http") {
    return (
      <span data-app-icon="http" className={`${frameClass} ${neutralBorder}`}>
        <Globe className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    );
  }

  return (
    <span data-app-icon="unknown" className={`${frameClass} ${neutralBorder}`}>
      <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
    </span>
  );
});

const DEVICE_TYPE_LABEL: Record<PublicDeviceType, string> = {
  desktop: "Desktop Computer",
  laptop: "Laptop",
  smartphone: "Smartphone",
  tablet: "Tablet",
  smart_tv: "Smart TV",
  printer: "Printer",
  server: "Server",
  network_device: "Network Device",
  unknown: "Network Client",
};

export const DeviceTypeIcon = React.memo(function DeviceTypeIcon({
  deviceType = "unknown",
  isLightTheme = false,
  sizeClass = "h-6 w-6",
}: {
  deviceType?: PublicDeviceType;
  isLightTheme?: boolean;
  sizeClass?: string;
}) {
  const safeType: PublicDeviceType =
    deviceType && deviceType in DEVICE_TYPE_LABEL ? deviceType : "unknown";
  const label = DEVICE_TYPE_LABEL[safeType];
  const badgeClass = isLightTheme
    ? "border-slate-200 bg-slate-100 text-slate-700"
    : "border-slate-700/80 bg-slate-800 text-slate-300";

  let iconEl: React.ReactNode;
  switch (safeType) {
    case "desktop":
      iconEl = <Monitor className="h-3.5 w-3.5" aria-hidden="true" />;
      break;
    case "laptop":
      iconEl = <Laptop className="h-3.5 w-3.5" aria-hidden="true" />;
      break;
    case "smartphone":
      iconEl = <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />;
      break;
    case "tablet":
      iconEl = <Tablet className="h-3.5 w-3.5" aria-hidden="true" />;
      break;
    case "smart_tv":
      iconEl = <Tv className="h-3.5 w-3.5" aria-hidden="true" />;
      break;
    case "printer":
      iconEl = <Printer className="h-3.5 w-3.5" aria-hidden="true" />;
      break;
    case "server":
      iconEl = <Server className="h-3.5 w-3.5" aria-hidden="true" />;
      break;
    case "network_device":
      iconEl = <Router className="h-3.5 w-3.5" aria-hidden="true" />;
      break;
    default:
      iconEl = <Network className="h-3.5 w-3.5" aria-hidden="true" />;
      break;
  }

  return (
    <span
      data-device-type={safeType}
      title={label}
      aria-label={label}
      className={`inline-flex ${sizeClass} shrink-0 items-center justify-center rounded border ${badgeClass}`}
    >
      {iconEl}
    </span>
  );
});
