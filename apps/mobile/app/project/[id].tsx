import { useState } from "react";
import { Alert, Linking, ScrollView } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import * as DocumentPicker from "expo-document-picker";
import { useSignature } from "../../components/SignaturePad";
import { Button, Card, Field, H, Notice, T } from "../../components/ui";
import { errText, fmtDate, money, supabase, uploadFile } from "../../lib/supabase";
import { useVendor } from "../../lib/vendor";

export default function ProjectScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const v = useVendor();
  const a = v.assignments.find((x) => x.id === id);
  const sig = useSignature();
  const [boq, setBoq] = useState("");
  const [boqFile, setBoqFile] = useState<DocumentPicker.DocumentPickerAsset | null>(null);
  const [signer, setSigner] = useState("");
  const [pct, setPct] = useState("");
  const [done, setDone] = useState("");
  const [issues, setIssues] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  if (!a || !v.vendor) return <T mute>Project not found.</T>;
  const p = a.projects, approved = v.vendor.status === "approved";

  async function act(fn: () => Promise<void>, ok: string) {
    setBusy(true); setMsg(null);
    try { await fn(); await v.reload(); Alert.alert(ok); } catch (e) { setMsg(errText(e)); }
    setBusy(false);
  }
  async function openContract() {
    const { data } = await supabase.storage.from("contracts").createSignedUrl(a!.contract_file_path!, 600);
    if (data?.signedUrl) Linking.openURL(data.signedUrl);
  }
  const submitBoq = () => act(async () => {
    let path: string | null = null;
    if (boqFile) {
      const ext = (boqFile.name.split(".").pop() || "pdf").toLowerCase().replace(/[^a-z0-9]/g, "");
      path = await uploadFile("contracts", `${p.id}/${a.id}/boq-${Date.now()}.${ext}`, boqFile.uri, boqFile.mimeType ?? "application/pdf");
    }
    const { error } = await supabase.rpc("submit_boq", { assignment: a.id, amount: Number(boq.replace(/[^\d.]/g, "")), file_path: path });
    if (error) throw error;
  }, "BOQ submitted for approval.");
  const signContract = () => act(async () => {
    const uid = v.session!.user.id;
    const path = `${uid}/contract-${a.id}-${Date.now()}.svg`;
    const { error: upErr } = await supabase.storage.from("signatures").upload(path, sig.toSvg(), { contentType: "image/svg+xml" });
    if (upErr) throw upErr;
    const { error } = await supabase.rpc("sign_contract", { assignment: a.id, p_signer: signer, p_signature_path: path });
    if (error) throw error;
  }, "Contract signed. Your mobilization plan is next.");
  const submitWeekly = () => act(async () => {
    const { data: week, error: wErr } = await supabase.rpc("current_week_ending", { pid: p.id });
    if (wErr) throw wErr;
    const { error } = await supabase.from("weekly_reports").insert({
      project_id: p.id, vendor_id: v.vendor!.id, week_ending: week, percent_complete: Math.min(100, Math.max(0, Number(pct))),
      work_done: done.trim(), issues: issues.trim() || null, next_week: next.trim() || null,
    });
    if (error) throw error.code === "23505" ? new Error("You already sent this week's report.") : error;
    setPct(""); setDone(""); setIssues(""); setNext("");
  }, "Weekly report submitted.");

  return (
    <ScrollView contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled" scrollEnabled>
      <H size={24}>{p.name}</H>
      <T mute>{p.address}</T>
      {!approved && <Notice text="Contract documents unlock after Gohit 360 approves your profile." />}

      {approved && (<Card>
        <H size={16}>Contract documents</H>
        {a.contract_file_path ? <Button title="Open contract documents" ghost onPress={openContract} /> : <T small mute>Gohit 360 hasn't uploaded them yet.</T>}
      </Card>)}

      {approved && a.stage === "boq_due" && (<Card>
        <H size={16}>Submit your BOQ</H>
        {a.review_note && <Notice bad text={`Returned: ${a.review_note}`} />}
        <Field label={`BOQ total (${p.currency})`} value={boq} onChangeText={setBoq} keyboardType="decimal-pad" />
        <Button title={boqFile ? `Selected: ${boqFile.name}` : "Attach BOQ file"} ghost onPress={async () => {
          const r = await DocumentPicker.getDocumentAsync({ type: ["application/pdf", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "image/*"] });
          if (!r.canceled) setBoqFile(r.assets[0]);
        }} />
        <Button title="Submit BOQ" onPress={submitBoq} busy={busy} disabled={!(Number(boq.replace(/[^\d.]/g, "")) > 0)} />
      </Card>)}
      {a.stage === "boq_review" && <Notice text={`BOQ of ${money(a.boq_amount ?? 0, p.currency)} is with Gohit 360 for approval.`} />}

      {a.stage === "contract_to_sign" && (<Card>
        <H size={16}>Sign contract</H>
        <T small>BOQ approved: {money(a.boq_amount ?? 0, p.currency)}. Read the contract documents, then sign.</T>
        <Field label="Full name" value={signer} onChangeText={setSigner} />
        {sig.view}
        <Button title="Clear signature" ghost onPress={sig.clear} />
        <Button title="Sign contract" onPress={signContract} busy={busy} disabled={sig.isEmpty || !signer.trim()} />
      </Card>)}
      {a.stage === "awaiting_mobilization" && <Notice text={`Contract signed ${fmtDate(a.contract_signed_at)}. Waiting for your mobilization plan.`} />}

      {a.stage === "mobilized" && (<>
        <Card done><H size={16}>Mobilization plan</H><T>{a.mobilization_plan}</T></Card>
        <Card>
          <H size={16}>Site</H>
          {v.openVisitProject === p.id
            ? <Button title="Scan QR to check out" onPress={() => router.push("/scan")} />
            : <Button title="Scan site QR to check in" onPress={() => router.push("/scan")} disabled={!!v.openVisitProject} />}
        </Card>
        <Card>
          <H size={16}>Weekly progress report</H>
          <T small mute>Due Friday 7 pm ({p.timezone} time).</T>
          <Field label="Percent complete (0–100)" value={pct} onChangeText={setPct} keyboardType="number-pad" />
          <Field label="Work done this week" value={done} onChangeText={setDone} multiline />
          <Field label="Issues or delays" value={issues} onChangeText={setIssues} />
          <Field label="Plan for next week" value={next} onChangeText={setNext} />
          <Button title="Submit report" onPress={submitWeekly} busy={busy} disabled={!done.trim() || pct === "" || isNaN(Number(pct))} />
        </Card>
      </>)}
      {msg && <T tone="acc">{msg}</T>}
    </ScrollView>
  );
}
