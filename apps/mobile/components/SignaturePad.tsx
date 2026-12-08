import { useRef, useState } from "react";
import { PanResponder, View } from "react-native";
import Svg, { Path } from "react-native-svg";

// Captures strokes and produces a small SVG document of the signature.
export function useSignature() {
  const [paths, setPaths] = useState<string[]>([]);
  const current = useRef("");
  const [, force] = useState(0);
  const size = useRef({ w: 300, h: 150 });

  const responder = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: (e) => { const { locationX: x, locationY: y } = e.nativeEvent; current.current = `M${x.toFixed(1)} ${y.toFixed(1)}`; force((n) => n + 1); },
    onPanResponderMove: (e) => { const { locationX: x, locationY: y } = e.nativeEvent; current.current += ` L${x.toFixed(1)} ${y.toFixed(1)}`; force((n) => n + 1); },
    onPanResponderRelease: () => { const d = current.current; current.current = ""; if (d.includes("L")) setPaths((p) => [...p, d]); },
  })).current;

  const view = (
    <View onLayout={(e) => { size.current = { w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height }; }}
      {...responder.panHandlers}
      style={{ height: 150, backgroundColor: "#fff", borderRadius: 8, borderWidth: 1.5, borderStyle: "dashed", borderColor: "#5d5852" }}>
      <Svg width="100%" height="100%">
        {[...paths, current.current].filter(Boolean).map((d, i) => (
          <Path key={i} d={d} stroke="#161412" strokeWidth={2.4} fill="none" strokeLinecap="round" strokeLinejoin="round" />))}
      </Svg>
    </View>
  );

  const toSvg = () => {
    const { w, h } = size.current;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(w)}" height="${Math.round(h)}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="#fff"/>${paths
      .map((d) => `<path d="${d}" stroke="#161412" stroke-width="2.4" fill="none" stroke-linecap="round"/>`).join("")}</svg>`;
  };

  return { view, isEmpty: paths.length === 0, clear: () => setPaths([]), toSvg };
}
