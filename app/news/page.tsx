import type { Metadata } from "next";
import PublicNews from "@/components/PublicNews";

export const metadata: Metadata = { title: "News and guides | yyfs", description: "How to choose home server hardware, and guides to the software you can run on it." };

/** Open to everyone: no account, setup or installation needed. */
export default function Page() {
  return <PublicNews />;
}
