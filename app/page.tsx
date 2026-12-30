"use client";
import dynamic from "next/dynamic";

// The desktop depends on the browser's size and storage, so it renders on the client only.
const Shell = dynamic(() => import("@/components/Shell"), { ssr: false });

export default function Page() {
  return <Shell />;
}
