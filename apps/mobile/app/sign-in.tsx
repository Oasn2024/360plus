import { useState } from "react";
import { ScrollView } from "react-native";
import { router } from "expo-router";
import { Button, Card, Field, H, T } from "../components/ui";
import { errText, supabase } from "../lib/supabase";

// Email sign-in with a 6-digit code. Signing in this way also verifies the vendor's email.
export default function SignIn() {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function send() {
    setBusy(true); setMsg(null);
    const { error } = await supabase.auth.signInWithOtp({ email: email.trim(), options: { shouldCreateUser: true } });
    setBusy(false);
    if (error) setMsg(errText(error)); else setSent(true);
  }
  async function verify() {
    setBusy(true); setMsg(null);
    const { error } = await supabase.auth.verifyOtp({ email: email.trim(), token: code.trim(), type: "email" });
    setBusy(false);
    if (error) setMsg(errText(error)); else router.replace("/");
  }

  return (
    <ScrollView contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
      <H size={34}>360+</H>
      <T mute>Gohit 360 vendor app. Use the email address your invitation was sent to.</T>
      <Card>
        {!sent ? (<>
          <Field label="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoComplete="email" />
          <Button title="Email me a code" onPress={send} busy={busy} disabled={!email.includes("@")} />
        </>) : (<>
          <T>We sent a 6-digit code to {email}.</T>
          <Field label="Code" value={code} onChangeText={setCode} keyboardType="number-pad" autoComplete="one-time-code" />
          <Button title="Sign in" onPress={verify} busy={busy} disabled={code.trim().length < 6} />
          <Button title="Use a different email" ghost onPress={() => { setSent(false); setCode(""); }} />
        </>)}
        {msg && <T tone="acc">{msg}</T>}
      </Card>
    </ScrollView>
  );
}
