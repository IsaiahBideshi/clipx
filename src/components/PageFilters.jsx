import { Button } from "@mui/material";
import TuneIcon from "@mui/icons-material/Tune";
import RefreshButton from "./RefreshButton.jsx";
import "./pagefilters.css";

export function PageHero({ title, count, subtitle, onRefresh, filtersOpen, onToggleFilters, activeFilters, children }) {
  return (
    <div className="page-hero">
      <div className="page-hero-heading">
        <div className="page-hero-title">
          <h2>{title}</h2>
          {count != null && <div className="clip-count">{count} clip{count === 1 ? "" : "s"}</div>}
          <RefreshButton onRefresh={onRefresh} />
        </div>
        {subtitle}
      </div>
      <div className="page-hero-actions">
        {children}
        {onToggleFilters && (
          <button
            type="button"
            className={`page-hero-filters${filtersOpen ? " open" : ""}`}
            aria-expanded={filtersOpen}
            onClick={onToggleFilters}
          >
            <TuneIcon />
            Filters
            {activeFilters > 0 && <span className="page-hero-filters-count">{activeFilters}</span>}
          </button>
        )}
      </div>
    </div>
  );
}

export function FilterPanel({ label, onClear, footer, children }) {
  return (
    <section className="search" aria-label={label}>
      <div className="search-grid">{children}</div>
      <div className="search-actions">
        {footer}
        <Button className="search-clear" size="small" variant="outlined" onClick={onClear}>Clear filters</Button>
      </div>
    </section>
  );
}
