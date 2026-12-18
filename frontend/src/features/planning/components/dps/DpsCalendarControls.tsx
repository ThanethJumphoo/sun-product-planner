import React, { useRef } from 'react';
import { ChevronLeft, ChevronRight, Wand2, Trash2, Calendar } from 'lucide-react';
import { format } from 'date-fns';

interface DpsCalendarControlsProps {
  currentDay: Date;
  prevDay: () => void;
  nextDay: () => void;
  goToToday: () => void;
  onSelectDate?: (date: Date) => void;
  onAutoAllocate?: () => void;
  onClearAllocate?: () => void;
}

export const DpsCalendarControls: React.FC<DpsCalendarControlsProps> = ({
  currentDay,
  prevDay,
  nextDay,
  goToToday,
  onSelectDate,
  onAutoAllocate,
  onClearAllocate,
}) => {
  const dateInputRef = useRef<HTMLInputElement>(null);

  const handleOpenPicker = () => {
    const input = dateInputRef.current;
    if (!input) return;
    if (typeof input.showPicker === 'function') {
      try {
        input.showPicker();
        return;
      } catch {
        // Fallback below if browser blocks showPicker
      }
    }
    input.click();
  };

  const handleDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.value || !onSelectDate) return;
    const [y, m, d] = e.target.value.split('-').map(Number);
    if (!isNaN(y) && !isNaN(m) && !isNaN(d)) {
      onSelectDate(new Date(y, m - 1, d));
    }
  };

  return (
    <div className="bg-white rounded-t-xl border-t border-x border-slate-200 p-4 flex items-center justify-between shrink-0">
      <div className="flex items-center gap-3">
        <button
          onClick={prevDay}
          className="p-2 hover:bg-slate-100 rounded-full transition-colors text-slate-600"
          title="Previous day"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>

        <div className="relative flex items-center">
          <button
            type="button"
            onClick={handleOpenPicker}
            className="flex items-center justify-center gap-2.5 px-4 py-1.5 min-w-[260px] rounded-lg hover:bg-slate-100 transition-colors group"
            title="Click to pick date from calendar"
          >
            <h2 className="text-xl font-bold text-slate-800 text-center">
              {format(currentDay, 'MMMM d, yyyy')}
            </h2>
            <Calendar className="w-4 h-4 text-slate-400 group-hover:text-primary transition-colors" />
          </button>
          <input
            ref={dateInputRef}
            type="date"
            value={format(currentDay, 'yyyy-MM-dd')}
            onChange={handleDateChange}
            aria-label="Select DPS date"
            className="sr-only"
            tabIndex={-1}
          />
        </div>

        <button
          onClick={nextDay}
          className="p-2 hover:bg-slate-100 rounded-full transition-colors text-slate-600"
          title="Next day"
        >
          <ChevronRight className="w-5 h-5" />
        </button>
      </div>
      <div className="flex items-center gap-3">
        {onClearAllocate && (
          <button
            onClick={onClearAllocate}
            className="flex items-center gap-2 px-4 py-2 bg-white text-red-600 border border-red-200 text-sm font-medium rounded-lg hover:bg-red-50 hover:border-red-300 transition-colors shadow-sm"
          >
            <Trash2 size={16} />
            Clear
          </button>
        )}
        <button
          onClick={goToToday}
          className="px-4 py-2 text-sm font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
        >
          Today
        </button>
        {onAutoAllocate && (
          <button
            onClick={onAutoAllocate}
            className="flex items-center gap-2 px-4 py-2 bg-primary text-white text-sm font-medium rounded-lg hover:bg-primary/90 transition-colors shadow-sm"
          >
            <Wand2 size={16} />
            Auto Allocate
          </button>
        )}
      </div>
    </div>
  );
};
