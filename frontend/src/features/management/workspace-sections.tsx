import type { LucideIcon } from 'lucide-react';

export interface WorkspaceSection {
  value: string;
  label: string;
  icon: LucideIcon;
}

export function WorkspaceSections({
  sections,
  current,
  onSelect,
  label,
}: {
  sections: WorkspaceSection[];
  current: string;
  onSelect: (value: string) => void;
  label: string;
}) {
  return (
    <nav className="workspace-sections" aria-label={label}>
      {sections.map(({ value, label, icon: Icon }) => (
        <button
          type="button"
          key={value}
          aria-pressed={value === current}
          onClick={() => onSelect(value)}
        >
          <Icon size={18} aria-hidden="true" />
          {label}
        </button>
      ))}
    </nav>
  );
}
