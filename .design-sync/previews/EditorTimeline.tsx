import { EditorTimeline } from "clipx";

function Surface({ children, width = 420, height }) {
  return (
    <div style={{ background: "var(--page-surface)", padding: 24, width, height, position: "relative", transform: "translateZ(0)", fontFamily: "var(--app-font)", color: "#f7f8ff" }}>
      {children}
    </div>
  );
}

export const Trimmed = () => (
  <Surface width={760}>
    <EditorTimeline duration={30} currentTime={11} sections={[{ index: 0, start: 4, end: 22, at: 4 }]} onSeek={() => {}} onTrim={() => {}} />
  </Surface>
);

export const FullLength = () => (
  <Surface width={760}>
    <EditorTimeline duration={30} currentTime={3} sections={[{ index: 0, start: 0, end: 30, at: 0 }]} onSeek={() => {}} onTrim={() => {}} />
  </Surface>
);
