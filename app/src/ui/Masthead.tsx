// The top of every page: the name, and whose eyes you are looking through.

export interface MastheadProps<View extends string> {
  views: { id: View; label: string }[];
  current: View;
  onChange: (view: View) => void;
}

export function Masthead<View extends string>({ views, current, onChange }: MastheadProps<View>) {
  return (
    <header className="masthead">
      <div>
        <h1 className="wordmark">ZeroHour</h1>
        <p className="tagline">No exam paper exists until the exam starts.</p>
      </div>
      <nav className="roles" aria-label="Viewing as">
        <span className="roles-label">Viewing as</span>
        {views.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={current === id} onClick={() => onChange(id)}>
            {label}
          </button>
        ))}
      </nav>
    </header>
  );
}
