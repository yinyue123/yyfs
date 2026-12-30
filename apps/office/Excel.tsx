"use client";
import { XlsxEditor } from "@betteroffice/xlsx-react";
import { OfficeShell } from "./OfficeShell";

export default function Excel() {
  return (
    <OfficeShell kind="excel" extn="xlsx" app="Excel" noun="workbook">
      {(p) => <XlsxEditor showSheetHeaders file={p.bytes} fileName={p.name} onSave={p.onSave} downloadOnSave={false} autosave={{ idleMs: 1200 }} onSaveState={p.onState} onError={p.onError} onReady={(api) => p.bind(() => api.save())} style={{ height: "100%" }} />}
    </OfficeShell>
  );
}
