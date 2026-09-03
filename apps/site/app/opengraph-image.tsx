import { ImageResponse } from "next/og";

import { siteRelease, siteTagline } from "@/lib/site-config";

export const alt = `Maia OS — ${siteTagline}`;
export const contentType = "image/png";
export const size = { height: 630, width: 1200 };

const SocialBrand = () => (
  <div
    style={{
      alignItems: "center",
      display: "flex",
      fontSize: 26,
      fontWeight: 600,
      gap: 18,
    }}
  >
    <div
      style={{
        alignItems: "center",
        background: "#171717",
        borderRadius: 12,
        color: "#fafafa",
        display: "flex",
        fontSize: 20,
        height: 52,
        justifyContent: "center",
        width: 52,
      }}
    >
      M
    </div>
    Maia OS
    <div
      style={{
        border: "1px solid #d4d4d4",
        borderRadius: 999,
        color: "#525252",
        display: "flex",
        fontSize: 16,
        fontWeight: 400,
        marginLeft: 10,
        padding: "8px 14px",
      }}
    >
      {siteRelease.label}
    </div>
  </div>
);

const SocialMessage = () => (
  <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
    <div
      style={{
        display: "flex",
        fontSize: 72,
        fontWeight: 600,
        letterSpacing: -3,
        lineHeight: 1.05,
        maxWidth: 960,
      }}
    >
      {siteTagline}
    </div>
    <div
      style={{
        color: "#525252",
        display: "flex",
        fontSize: 25,
        lineHeight: 1.4,
        maxWidth: 860,
      }}
    >
      A local-first control plane for durable AI work.
    </div>
  </div>
);

const SocialFooter = () => (
  <div
    style={{
      borderTop: "1px solid #d4d4d4",
      color: "#525252",
      display: "flex",
      fontSize: 18,
      justifyContent: "space-between",
      paddingTop: 28,
    }}
  >
    <span>Open source · Local first</span>
    <span>maia-os.vllnt.com</span>
  </div>
);

const OpenGraphImage = () =>
  new ImageResponse(
    <div
      style={{
        alignItems: "stretch",
        background: "#fafafa",
        color: "#171717",
        display: "flex",
        flexDirection: "column",
        fontFamily: "Arial, sans-serif",
        height: "100%",
        justifyContent: "space-between",
        padding: "72px 80px",
        width: "100%",
      }}
    >
      <SocialBrand />
      <SocialMessage />
      <SocialFooter />
    </div>,
    size,
  );

export default OpenGraphImage;
