// One titled block of the side panel.
export default function Section({ title, icon: Icon, children, action }) {
  return (
    <section className="border-b border-edge px-3 py-3">
      <h3 className="mb-2 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        <Icon size={13} /> <span className="mr-auto">{title}</span>
        {action}
      </h3>
      <div className="space-y-1">{children}</div>
    </section>
  );
}
