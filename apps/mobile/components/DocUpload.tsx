import { useState } from "react";
import { Pressable, Switch, Text, View } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { Button, Field, T, useColors } from "./ui";
import { errText, supabase, uploadFile } from "../lib/supabase";

type Kind = "certification" | "government_id" | "utility_bill";
const ID_TYPES = ["National ID (NIN)", "International passport", "Driver's licence", "Voter's card"];

// Pick a PDF or photo, upload it to the vendor's private folder and record it with its expiry date.
export default function DocUpload({ vendorId, kind, defaultName, onDone }: { vendorId: string; kind: Kind; defaultName?: string; onDone: () => void }) {
  const c = useColors();
  const [name, setName] = useState(defaultName ?? (kind === "government_id" ? ID_TYPES[0] : kind === "utility_bill" ? "Utility bill" : ""));
  const [expiry, setExpiry] = useState("");
  const [matches, setMatches] = useState(false);
  const [file, setFile] = useState<DocumentPicker.DocumentPickerAsset | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const needsExpiry = kind !== "utility_bill";
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(expiry) && !isNaN(Date.parse(expiry));

  async function pick() {
    const r = await DocumentPicker.getDocumentAsync({ type: ["application/pdf", "image/*"], copyToCacheDirectory: true });
    if (!r.canceled) setFile(r.assets[0]);
  }
  async function save() {
    if (!file) return;
    setBusy(true); setMsg(null);
    try {
      const ext = (file.name.split(".").pop() || "bin").toLowerCase().replace(/[^a-z0-9]/g, "");
      const path = `${vendorId}/${kind}-${Date.now()}.${ext}`;
      await uploadFile("vendor-docs", path, file.uri, file.mimeType ?? "application/octet-stream");
      const { error } = await supabase.from("vendor_documents").insert({
        vendor_id: vendorId, kind, name: name.trim(), file_path: path,
        expires_on: needsExpiry ? expiry : null, matches_ids: kind === "utility_bill" ? matches : null,
      });
      if (error) throw error;
      setFile(null); setExpiry(""); onDone();
    } catch (e) { setMsg(errText(e)); }
    setBusy(false);
  }

  return (
    <View>
      {kind === "government_id" ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
          {ID_TYPES.map((t) => (
            <Pressable key={t} onPress={() => setName(t)} style={{ borderWidth: 1.5, borderColor: name === t ? c.acc : c.line, borderRadius: 16, paddingHorizontal: 10, paddingVertical: 6 }}>
              <Text style={{ color: c.ink, fontSize: 13 }}>{t}</Text>
            </Pressable>))}
        </View>
      ) : <Field label="Document name" value={name} onChangeText={setName} />}
      {needsExpiry && <Field label="Expiry date (YYYY-MM-DD)" value={expiry} onChangeText={setExpiry} placeholder="2027-06-30" keyboardType="numbers-and-punctuation" />}
      {kind === "utility_bill" && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 8 }}>
          <Switch value={matches} onValueChange={setMatches} />
          <T small>Name and address match my government IDs</T>
        </View>)}
      <Button title={file ? `Selected: ${file.name}` : "Choose file or photo"} ghost onPress={pick} />
      <Button title="Upload" onPress={save} busy={busy}
        disabled={!file || !name.trim() || (needsExpiry && !validDate) || (kind === "utility_bill" && !matches)} />
      {msg && <T tone="acc">{msg}</T>}
    </View>
  );
}
