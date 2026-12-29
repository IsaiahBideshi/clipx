import { useRef } from "react";
import { Button, IconButton, LinearProgress, Slider, TextField, ToggleButton, ToggleButtonGroup, Tooltip } from "@mui/material";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import ClosedCaptionIcon from "@mui/icons-material/ClosedCaption";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import SubtitlesIcon from "@mui/icons-material/Subtitles";
import TitleIcon from "@mui/icons-material/Title";
import { TEXT_FONTS, TEXT_SIZES } from "../lib/texts.js";

const LOOKS = [
  { value: "outline", label: "Outline" },
  { value: "box", label: "Box" },
  { value: "plain", label: "Plain" },
];
const COLORS = ["#ffffff", "#000000", "#ffe14d", "#ff5c5c", "#5ce07f", "#5cc8ff", "#c98bff"];

function blurWhenPicked(input) {
  input?.addEventListener("change", () => input.blur());
}

function blurControls() {
  if (!document.activeElement?.matches("textarea, input[type=color]")) {
    document.activeElement?.blur();
  }
}

function AutoCaptions({ captions, disabled, onStart }) {
  const { progress, message, installed, cancel } = captions;
  if (progress) {
    const { listening, percent } = progress;
    const waiting = listening && !percent;
    return (
      <div className="text-options-captions" role="status">
        <div className="text-options-heading">
          <span>{listening ? "Listening" : "Downloading"}…{waiting ? "" : ` ${percent}%`}</span>
          <Button size="small" onClick={cancel}>Cancel</Button>
        </div>
        <LinearProgress variant={waiting ? "indeterminate" : "determinate"} value={percent} aria-label="Auto captions" />
      </div>
    );
  }

  return (
    <div className="text-options-captions">
      <Button fullWidth variant="outlined" size="small" startIcon={<ClosedCaptionIcon />} disabled={disabled} onClick={onStart}>Auto captions</Button>
      {message
        ? <p className={message.failed ? "part-options-error" : "part-options-note"} role="status">{message.text}</p>
        : !installed && <p className="part-options-note">Auto captions needs a 200 MB download the first time.</p>}
    </div>
  );
}

export default function TextOptions({ item, inputRef, captions, canCaption, position, count, onAdd, onCaptions, onStep, onChange, onDelete, onDeleteAll }) {
  const typingRef = useRef(null);
  const startTyping = () => {
    typingRef.current = {};
  };
  const step = (direction) => {
    startTyping();
    onStep(direction);
  };

  return (
    <div className="part-options" onPointerUp={blurControls}>
      <div className="text-options-add">
        <Button variant="outlined" size="small" startIcon={<TitleIcon />} onClick={() => onAdd("text")}>Add text</Button>
        <Button variant="outlined" size="small" startIcon={<SubtitlesIcon />} onClick={() => onAdd("subtitle")}>Add subtitle</Button>
      </div>
      <AutoCaptions captions={captions} disabled={!canCaption} onStart={onCaptions} />
      {!item && (
        <p className="part-options-note">
          Text can go anywhere on the video. Subtitles share one place and style, and Auto captions writes them from what's said into your mic. Click one on the video or the timeline to change it.
        </p>
      )}

      {item && (
        <>
          <div className="text-options-heading">
            <p className="eyebrow">{item.kind === "subtitle" ? `Subtitle ${position + 1} of ${count}` : "Text"}</p>
            {item.kind === "subtitle" && (
              <div className="text-options-steps">
                <Tooltip title="Previous subtitle">
                  <span><IconButton size="small" aria-label="Previous subtitle" disabled={position === 0} onClick={() => step(-1)}><ChevronLeftIcon /></IconButton></span>
                </Tooltip>
                <Tooltip title="Next subtitle (Ctrl + Enter)">
                  <span><IconButton size="small" aria-label="Next subtitle" disabled={position === count - 1} onClick={() => step(1)}><ChevronRightIcon /></IconButton></span>
                </Tooltip>
              </div>
            )}
            <Button size="small" color="error" startIcon={<DeleteOutlineIcon />} onClick={onDelete}>Delete</Button>
          </div>
          <TextField
            fullWidth
            multiline
            minRows={2}
            maxRows={6}
            size="small"
            value={item.text}
            inputRef={inputRef}
            slotProps={{ htmlInput: { "aria-label": item.kind === "subtitle" ? "Subtitle" : "Text", maxLength: 500 } }}
            onFocus={startTyping}
            onChange={(e) => onChange({ text: e.target.value }, typingRef.current)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.target.blur();
              } else if (e.key === "Enter" && e.ctrlKey && item.kind === "subtitle") {
                e.preventDefault();
                step(1);
              }
            }}
          />

          {item.kind === "subtitle" && (
            <div className="text-options-heading">
              <p className="part-options-note">The style and place below apply to every subtitle.</p>
              {count > 1 && <Button size="small" color="error" onClick={onDeleteAll}>Delete all</Button>}
            </div>
          )}

          <h5 id="text-font">Font</h5>
          <ToggleButtonGroup exclusive fullWidth size="small" color="primary" className="text-options-fonts" aria-labelledby="text-font" value={item.font} onChange={(_event, font) => font && onChange({ font })}>
            {TEXT_FONTS.map(({ name, label, weight }) => (
              <ToggleButton key={name} value={name} style={{ fontFamily: `"${name}"`, fontWeight: weight }}>{label}</ToggleButton>
            ))}
          </ToggleButtonGroup>

          <h5>Size</h5>
          <Slider
            size="small"
            min={TEXT_SIZES.text[0] * 100}
            max={TEXT_SIZES.text[1] * 100}
            step={0.5}
            value={item.size * 100}
            aria-label="Text size"
            onChange={(_event, value) => onChange({ size: value / 100 })}
          />

          <h5 id="text-look">Look</h5>
          <ToggleButtonGroup exclusive fullWidth size="small" color="primary" aria-labelledby="text-look" value={item.look} onChange={(_event, look) => look && onChange({ look })}>
            {LOOKS.map(({ value, label }) => <ToggleButton key={value} value={value}>{label}</ToggleButton>)}
          </ToggleButtonGroup>

          <h5>Color</h5>
          <input
            ref={blurWhenPicked}
            type="color"
            className="text-options-color"
            list="text-colors"
            value={item.color}
            aria-label="Text color"
            onFocus={startTyping}
            onChange={(e) => onChange({ color: e.target.value }, typingRef.current)}
          />
          <datalist id="text-colors">
            {COLORS.map((color) => <option key={color} value={color} />)}
          </datalist>
        </>
      )}
    </div>
  );
}
