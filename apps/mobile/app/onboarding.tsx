import { useState, type ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { Redirect, router } from "expo-router";
import DocUpload from "../components/DocUpload";
import { Button, Card, Field, H, Notice, Stamp, T } from "../components/ui";
import { daysUntil, errText, HIGH_VALUE, supabase } from "../lib/supabase";
import { useVendor } from "../lib/vendor";

const CERT_NAME: Record<string, string> = {
  electrical: "Electrical licence", hvac: "HVAC installer certificate", civil_construction: "Civil construction licence",
  welding: "Certified welder card", product_supplier: "ISO standard certificate", other: "Trade certificate",
};

function Step({ n, title, done, children, summary }: { n: number; title: string; done: boolean; children?: ReactNode; summary?: string }) {
  return (
    <Card done={done}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <H size={16}>{n}. {title}</H>{done && <Stamp label="Done" tone="ok" />}
      </View>
      {done ? (summary ? <T small mute>{summary}</T> : null) : children}
    </Card>
  );
}

export default function Onboarding() {
  const v = useVendor();
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  if (!v.session) return <Redirect href="/sign-in" />;
  if (!v.vendor) return <Redirect href="/" />;
  const vendor = v.vendor;

  const valid = (k: string) => v.docs.filter((d) => d.kind === k && d.status !== "rejected" && (!d.expires_on || daysUntil(d.expires_on) >= 0));
  const certs = valid("certification"), ids = valid("government_id");
  const needsBill = v.assignments.some((a) => a.projects.value >= HIGH_VALUE);
  const bill = v.docs.some((d) => d.kind === "utility_bill" && d.status !== "rejected" && d.matches_ids);
  const steps = [v.phoneVerified, true, certs.length > 0, ids.length >= 2, !needsBill || bill];
  const doneCount = steps.filter(Boolean).length;

  async function sendCode() {
    setBusy(true); setMsg(null);
    const { error } = await supabase.auth.updateUser({ phone: phone.trim() });
    setBusy(false);
    if (error) setMsg(errText(error)); else setCodeSent(true);
  }
  async function verifyCode() {
    setBusy(true); setMsg(null);
    const { error } = await supabase.auth.verifyOtp({ phone: phone.trim(), token: code.trim(), type: "phone_change" });
    setBusy(false);
    if (error) setMsg(errText(error)); else v.reload();
  }
  async function submit() {
    setBusy(true); setMsg(null);
    const { error } = await supabase.rpc("submit_vendor_profile");
    setBusy(false);
    if (error) return setMsg(errText(error));
    await v.reload(); router.replace("/");
  }

  return (
    <ScrollView contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
      <H size={24}>{vendor.company}</H>
      <T mute>{doneCount} of {steps.length} steps done. Complete every step, then submit for Gohit 360 approval.</T>
      {vendor.status === "rejected" && vendor.review_note && <Notice bad text={`Returned by Admin: ${vendor.review_note}`} />}

      {(v.assignments.length > 0 || v.openVisitProject) && (
        <Card>
          <T small>{v.openVisitProject ? "You are checked in on site." : "You can check in on site while you finish these steps."}</T>
          <Button title={v.openVisitProject ? "Scan QR to check out" : "Scan site QR to check in"} onPress={() => router.push("/scan")} />
        </Card>)}

      <Step n={1} title="Verify mobile number" done={v.phoneVerified}>
        <Field label="Mobile number (with country code)" value={phone} onChangeText={setPhone} keyboardType="phone-pad" placeholder="+234 803 555 0142" autoComplete="tel" />
        {!codeSent ? <Button title="Text me a code" onPress={sendCode} busy={busy} disabled={phone.trim().length < 8} /> : (<>
          <Field label="SMS code" value={code} onChangeText={setCode} keyboardType="number-pad" autoComplete="sms-otp" />
          <Button title="Verify" onPress={verifyCode} busy={busy} disabled={code.trim().length < 6} />
        </>)}
      </Step>
      <Step n={2} title="Verify email" done summary={`${v.session.user.email} verified at sign-in`} />
      <Step n={3} title="Certification" done={certs.length > 0} summary={certs.map((d) => d.name).join(", ")}>
        <DocUpload vendorId={vendor.id} kind="certification" defaultName={CERT_NAME[vendor.trade]} onDone={v.reload} />
      </Step>
      <Step n={4} title="Two government IDs" done={ids.length >= 2} summary={ids.map((d) => d.name).join(", ")}>
        <T small>{ids.length} of 2 uploaded</T>
        <DocUpload vendorId={vendor.id} kind="government_id" onDone={v.reload} />
      </Step>
      {needsBill && (
        <Step n={5} title="Utility bill" done={bill} summary="Uploaded">
          <T small>Required for projects valued at 900,000 or more. It must show the same name and address as your IDs.</T>
          <DocUpload vendorId={vendor.id} kind="utility_bill" onDone={v.reload} />
        </Step>)}

      <Button title="Submit for approval" onPress={submit} busy={busy} disabled={!steps.every(Boolean)} />
      {msg && <T tone="acc">{msg}</T>}
      <Button title="Sign out" ghost onPress={() => supabase.auth.signOut()} />
    </ScrollView>
  );
}
