import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps, useColorScheme } from "react-native";

export const light = { bg: "#e7e4df", panel: "#ffffff", ink: "#161412", mute: "#5d5852", line: "#cfcac2", soft: "#f3f1ed", acc: "#c8371e", ok: "#2f7d4f", warn: "#9a6412" };
export const dark = { bg: "#171513", panel: "#211e1b", ink: "#ece8e2", mute: "#a59f97", line: "#3a3530", soft: "#1c1a17", acc: "#e8603f", ok: "#5bb37f", warn: "#e0a64a" };
export const useColors = () => (useColorScheme() === "dark" ? dark : light);

export function Card({ children, done }: { children: ReactNode; done?: boolean }) {
  const c = useColors();
  return <View style={[s.card, { backgroundColor: done ? c.soft : c.panel, borderColor: c.line }]}>{children}</View>;
}

export function H({ children, size = 18 }: { children: ReactNode; size?: number }) {
  const c = useColors();
  return <Text style={{ color: c.ink, fontSize: size, fontWeight: "700", letterSpacing: -0.3, marginBottom: 6 }}>{children}</Text>;
}

export function T({ children, mute, small, tone }: { children: ReactNode; mute?: boolean; small?: boolean; tone?: "ok" | "warn" | "acc" }) {
  const c = useColors();
  return <Text style={{ color: tone ? c[tone] : mute ? c.mute : c.ink, fontSize: small ? 13 : 15, lineHeight: small ? 18 : 21, marginBottom: 4 }}>{children}</Text>;
}

export function Button({ title, onPress, ghost, busy, disabled }: { title: string; onPress: () => void; ghost?: boolean; busy?: boolean; disabled?: boolean }) {
  const c = useColors();
  const off = disabled || busy;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} disabled={off}
      style={({ pressed }) => [s.btn, { backgroundColor: ghost ? "transparent" : c.ink, borderColor: c.ink, opacity: off ? 0.45 : pressed ? 0.8 : 1 }]}>
      {busy ? <ActivityIndicator color={ghost ? c.ink : c.bg} /> : <Text style={{ color: ghost ? c.ink : c.bg, fontWeight: "700", fontSize: 15 }}>{title}</Text>}
    </Pressable>
  );
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  const c = useColors();
  return (
    <View style={{ marginBottom: 10 }}>
      <Text style={{ color: c.ink, fontSize: 13, fontWeight: "600", marginBottom: 4 }}>{label}</Text>
      <TextInput placeholderTextColor={c.mute} {...props}
        style={[s.input, { borderColor: c.line, color: c.ink, backgroundColor: c.panel }, props.multiline && { minHeight: 90, textAlignVertical: "top" }]} />
    </View>
  );
}

export function Stamp({ label, tone }: { label: string; tone: "ok" | "warn" | "acc" | "mute" }) {
  const c = useColors();
  return <Text style={[s.stamp, { color: c[tone], borderColor: c[tone] }]}>{label}</Text>;
}

export function Notice({ text, bad }: { text: string; bad?: boolean }) {
  const c = useColors();
  return <View style={[s.notice, { borderLeftColor: bad ? c.acc : c.warn, backgroundColor: c.soft }]}><Text style={{ color: c.ink, fontSize: 14 }}>{text}</Text></View>;
}

const s = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 12, padding: 14, marginBottom: 12 },
  btn: { minHeight: 46, borderRadius: 10, borderWidth: 1.5, alignItems: "center", justifyContent: "center", paddingHorizontal: 16, marginTop: 6 },
  input: { borderWidth: 1.5, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
  stamp: { alignSelf: "flex-start", borderWidth: 1.5, borderRadius: 4, paddingHorizontal: 8, paddingVertical: 1, fontSize: 12, fontWeight: "700", overflow: "hidden" },
  notice: { borderLeftWidth: 4, borderRadius: 6, padding: 12, marginBottom: 12 },
});
