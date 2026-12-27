export default function ClipInfo({ clip, game }) {
  const details = clip.savedMetadata?.game || game;
  const image = details?.image?.replace(/^\/\//, "https://");

  return (
    <div className="clip-info">
      {image && <img className="clip-info-game-image" src={image} alt="" />}
      <span className="clip-info-game-label">{clip.gameName || details?.label || details?.name || "Unknown Game"}</span>
      <span className="clip-info-date">{new Date(clip.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</span>
    </div>
  );
}
