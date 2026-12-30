"use client";
import { ExternalLink, RotateCw } from "lucide-react";
import { useEffect } from "react";
import { power, useEngine } from "@/lib/engine";
import { useWin } from "@/lib/store";
import { SoftIcon } from "@/components/software";
import { AppShell, Btn, Empty, TB } from "@/components/ui";

/** Window for an installed app's own web page. The page itself needs the server. */
export default function WebApp() {
  const { args, setTitle } = useWin(), s = useEngine((e) => e.software.find((x) => "app:" + x.id === args.path));
  useEffect(() => setTitle(s?.name ?? "Web App"), [s?.name, setTitle]);
  if (!s) return <AppShell title="Web App"><Empty title="This app is no longer installed" /></AppShell>;
  const url = `http://${location.hostname}:${s.web}`;
  return (
    <AppShell title={s.name} subtitle={s.running ? url : "Stopped"} tools={<><TB label="Reload" disabled><RotateCw size={17} /></TB><TB label="Open in new tab" disabled><ExternalLink size={17} /></TB></>}>
      <Empty icon={<SoftIcon of={s} size={92} />} title={s.running ? `${s.name} will open here` : `${s.name} is stopped`}>
        <p>{s.running ? `This is where its page appears, at ${url}, once the server is connected.` : "Start it to use its page."}</p>
        {!s.running && <Btn primary onClick={() => power(s.id, true)}>Start</Btn>}
      </Empty>
    </AppShell>
  );
}
