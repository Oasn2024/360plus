import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import DocUpload from "../components/DocUpload";
import { Card, H, Stamp, T, useColors } from "../components/ui";
import { daysUntil, fmtDate } from "../lib/supabase";
import { useVendor } from "../lib/vendor";

const KINDS = [["certification", "Certification"], ["government_id", "Government ID"], ["utility_bill", "Utility bill"]] as const;

export default function Documents() {
  const v = useVendor();
  const c = useColors();
  const [kind, setKind] = useState<(typeof KINDS)[number][0]>("certification");
  if (!v.vendor) return null;

  return (
    <ScrollView contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
      <H>On file</H>
      {v.docs.map((d) => {
        const n = d.expires_on ? daysUntil(d.expires_on) : null;
        return (
          <Card key={d.id}>
            <T>{d.name}</T>
            <T small mute>{d.kind.replace("_", " ")} · {d.expires_on ? `expires ${fmtDate(d.expires_on)}` : "no expiry"} · {d.status}</T>
            {n !== null && <Stamp label={n < 0 ? "Expired" : n <= 30 ? `${n} days left` : "Valid"} tone={n < 0 ? "acc" : n <= 30 ? "warn" : "ok"} />}
          </Card>);
      })}
      <H>Upload a new or renewed document</H>
      <T small mute>Renewals go to Gohit 360 for approval. You'll get reminders 30, 14 and 7 days before anything expires.</T>
      <View style={{ flexDirection: "row", gap: 6, marginVertical: 10 }}>
        {KINDS.map(([k, label]) => (
          <Pressable key={k} onPress={() => setKind(k)} style={{ borderWidth: 1.5, borderColor: kind === k ? c.acc : c.line, borderRadius: 16, paddingHorizontal: 10, paddingVertical: 6 }}>
            <Text style={{ color: c.ink, fontSize: 13 }}>{label}</Text>
          </Pressable>))}
      </View>
      <Card><DocUpload key={kind} vendorId={v.vendor.id} kind={kind} onDone={v.reload} /></Card>
    </ScrollView>
  );
}
