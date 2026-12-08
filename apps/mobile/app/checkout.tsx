import { useState } from "react";
import { Alert, Image, ScrollView, View } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as Location from "expo-location";
import { router, useLocalSearchParams } from "expo-router";
import { Button, Card, Field, H, T } from "../components/ui";
import { errText, supabase, uploadFile } from "../lib/supabase";
import { useVendor } from "../lib/vendor";

// Photos are resized to 1280 px and compressed on the phone (about 200–300 KB each) to stay within free storage.
async function compress(uri: string) {
  const img = await ImageManipulator.manipulate(uri).resize({ width: 1280 }).renderAsync();
  const out = await img.saveAsync({ compress: 0.6, format: SaveFormat.JPEG });
  return out.uri;
}

export default function Checkout() {
  const { t } = useLocalSearchParams<{ t: string }>();
  const v = useVendor();
  const [log, setLog] = useState("");
  const [photos, setPhotos] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  async function addPhoto(camera: boolean) {
    if (camera) {
      const p = await ImagePicker.requestCameraPermissionsAsync();
      if (!p.granted) return;
    }
    const r = camera
      ? await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.8 })
      : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.8, allowsMultipleSelection: true, selectionLimit: 6 });
    if (r.canceled) return;
    const small = await Promise.all(r.assets.map((a) => compress(a.uri)));
    setPhotos((p) => [...p, ...small].slice(0, 8));
  }

  async function submit() {
    setBusy(true);
    try {
      const pid = v.openVisitProject!, vid = v.vendor!.id;
      const paths = [];
      for (const [i, uri] of photos.entries()) {
        paths.push(await uploadFile("site-photos", `${pid}/${vid}/${Date.now()}-${i}.jpg`, uri, "image/jpeg"));
      }
      let lat: number | null = null, lng: number | null = null;
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.granted) {
        const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        lat = pos.coords.latitude; lng = pos.coords.longitude;
      }
      const { error } = await supabase.rpc("check_out", { p_qr: t, lat, lng, log, photos: paths });
      if (error) throw error;
      await v.reload();
      Alert.alert("Checked out", "Your visit log and photos are sent to Gohit 360.");
      router.dismissTo("/");
    } catch (e) { Alert.alert("Check-out failed", errText(e)); }
    setBusy(false);
  }

  return (
    <ScrollView contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
      <H>Site delivery log</H>
      <Card>
        <Field label="Work done and materials delivered" value={log} onChangeText={setLog} multiline />
        <T small mute>{photos.length} photo{photos.length === 1 ? "" : "s"} attached</T>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {photos.map((u) => <Image key={u} source={{ uri: u }} style={{ width: 64, height: 64, borderRadius: 6 }} />)}
        </View>
        <Button title="Take photo" ghost onPress={() => addPhoto(true)} />
        <Button title="Add from gallery" ghost onPress={() => addPhoto(false)} />
      </Card>
      <Button title="Check out" onPress={submit} busy={busy} disabled={!log.trim() || !t} />
    </ScrollView>
  );
}
