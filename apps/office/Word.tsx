"use client";
import { DocxEditor } from "@betteroffice/docx-react";
import "@betteroffice/docx-react/styles.css";
import { OfficeShell } from "./OfficeShell";

export default function Word() {
  return (
    <OfficeShell kind="word" extn="docx" app="Word" noun="document">
      {(p) => <DocxEditor documentBuffer={p.bytes} documentName={p.name} onSave={p.onSave} downloadOnSave={false} autosave={{ idleMs: 1200 }} onSaveState={p.onState} onError={p.onError} onReady={(api) => p.bind(() => api.save())} />}
    </OfficeShell>
  );
}
