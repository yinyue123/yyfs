"use client";
import { PptxEditor } from "@betteroffice/pptx-react";
import { OfficeShell } from "./OfficeShell";

export default function PowerPoint() {
  return (
    <OfficeShell kind="ppt" extn="pptx" app="PowerPoint" noun="presentation">
      {(p) => <PptxEditor file={p.bytes} fileName={p.name} onSave={p.onSave} downloadOnSave={false} autosave={{ idleMs: 1200 }} onSaveState={p.onState} onError={p.onError} onReady={(api) => p.bind(() => api.save())} style={{ height: "100%" }} />}
    </OfficeShell>
  );
}
