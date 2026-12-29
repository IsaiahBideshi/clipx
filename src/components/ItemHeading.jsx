import { Button, IconButton, Tooltip } from "@mui/material";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";

export default function ItemHeading({ title, steps, nextHint = "Next", onDelete }) {
  const { position, count, previous, next, onStep } = steps;
  const isSelected = position !== -1;
  if (!count) {
    return null;
  }

  return (
    <div className="item-heading">
      <p className="eyebrow" title={title}>{isSelected ? title : "On the timeline"}</p>
      {(!isSelected || count > 1) && (
        <div className="item-heading-steps">
          <Tooltip title="Previous">
            <span><IconButton size="small" aria-label="Previous" disabled={!previous} onClick={() => onStep(previous)}><ChevronLeftIcon /></IconButton></span>
          </Tooltip>
          <span>{isSelected ? `${position + 1} of ${count}` : count}</span>
          <Tooltip title={nextHint}>
            <span><IconButton size="small" aria-label="Next" disabled={!next} onClick={() => onStep(next)}><ChevronRightIcon /></IconButton></span>
          </Tooltip>
        </div>
      )}
      {isSelected && <Button size="small" color="error" startIcon={<DeleteOutlineIcon />} onClick={onDelete}>Delete</Button>}
    </div>
  );
}
