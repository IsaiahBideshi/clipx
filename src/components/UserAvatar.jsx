function getInitials(name) {
  return String(name || "?")
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => [...part][0])
    .join("")
    .toUpperCase() || "?";
}

export default function UserAvatar({ user, className }) {
  return user.avatar_url ? (
    <img src={user.avatar_url} alt={user.username} className={className} />
  ) : (
    <div className={className} aria-hidden="true">
      {getInitials(user.username)}
    </div>
  );
}
