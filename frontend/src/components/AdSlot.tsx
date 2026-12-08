interface AdSlotProps {
  placement: 'rail' | 'inline' | 'status' | 'sidebar';
}

export function AdSlot({ placement }: AdSlotProps) {
  return (
    <aside
      className={`luma-ad-slot luma-ad-slot--${placement}`}
      aria-label="Advertisement"
      data-ad-reservation={placement}
    >
      <span className="luma-ad-label">Advertisement</span>
      <span className="luma-ad-copy">Reserved advertising space</span>
    </aside>
  );
}
