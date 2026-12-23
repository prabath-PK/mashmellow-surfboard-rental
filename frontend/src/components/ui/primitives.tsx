import React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { AlertCircle, BookmarkCheck, CheckCircle2, Clock, Waves, Wrench, X } from 'lucide-react';
import { cn } from '../../lib/utils.ts';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 rounded-lg text-sm font-medium transition-all active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#159A9C] focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 whitespace-nowrap shrink-0 min-h-[44px] sm:min-h-[40px] cursor-pointer',
  {
    variants: {
      variant: {
        primary: 'bg-[#159A9C] text-white hover:bg-[#118385] shadow-xs',
        secondary: 'bg-[#123B50] text-white hover:bg-[#0E2E3F] shadow-xs',
        outline: 'border border-slate-200 bg-white text-[#263238] hover:bg-[#F5F7F6]',
        ghost: 'text-[#263238] hover:bg-[#F5F7F6]',
        destructive: 'bg-[#DC2626] text-white hover:bg-[#B91C1C]',
      },
      size: {
        default: 'px-4 py-2',
        sm: 'px-3 py-1.5 text-xs min-h-[38px] sm:min-h-[34px]',
        lg: 'px-6 py-3 text-base',
      },
    },
    defaultVariants: {
      variant: 'primary',
      size: 'default',
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, type = 'button', ...props }, ref) => (
    <button ref={ref} type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  ),
);
Button.displayName = 'Button';

export const Card: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({ className, ...props }) => (
  <div className={cn('rounded-xl border border-slate-200/90 bg-white text-[#263238] shadow-[0_1px_2px_rgba(18,59,80,0.04)]', className)} {...props} />
);

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => (
    <input
      ref={ref}
      className={cn(
        'flex h-11 sm:h-10 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-base sm:text-sm text-[#263238] placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#159A9C] disabled:bg-[#F5F7F6] disabled:text-slate-500',
        className,
      )}
      {...props}
    />
  ),
);
Input.displayName = 'Input';

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, ...props }, ref) => (
    <select
      ref={ref}
      className={cn(
        'flex h-11 sm:h-10 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-base sm:text-sm text-[#263238] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#159A9C] disabled:bg-[#F5F7F6]',
        className,
      )}
      {...props}
    />
  ),
);
Select.displayName = 'Select';

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => (
    <textarea
      ref={ref}
      className={cn(
        'flex min-h-[88px] w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-base sm:text-sm text-[#263238] placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#159A9C]',
        className,
      )}
      {...props}
    />
  ),
);
Textarea.displayName = 'Textarea';

export const FieldLabel: React.FC<{ children: React.ReactNode; htmlFor?: string; required?: boolean }> = ({
  children,
  htmlFor,
  required,
}) => (
  <label htmlFor={htmlFor} className="block text-xs font-semibold text-[#263238] mb-1.5">
    {children}
    {required && <span className="text-[#DC2626] ml-0.5">*</span>}
  </label>
);

export const StatusLabel: React.FC<{ status: string }> = ({ status }) => {
  const normalized = status.toUpperCase();

  // Available -> Green #16A34A
  if (['AVAILABLE', 'PAID', 'COMPLETED', 'APPROVED', 'CONVERTED', 'RETURNED', 'REFUNDED'].includes(normalized)) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-[#16A34A]/10 px-2 py-0.5 text-xs font-semibold text-[#16A34A] whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        {normalized.replaceAll('_', ' ')}
      </span>
    );
  }

  // Reserved -> Blue #2563EB
  if (['RESERVED', 'ALLOCATED'].includes(normalized)) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-[#2563EB]/10 px-2 py-0.5 text-xs font-semibold text-[#2563EB] whitespace-nowrap">
        <BookmarkCheck className="w-3.5 h-3.5 shrink-0" />
        {normalized.replaceAll('_', ' ')}
      </span>
    );
  }

  // Rented -> Teal #159A9C
  if (['RENTED', 'ACTIVE', 'HANDED_OVER'].includes(normalized)) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-[#159A9C]/12 px-2 py-0.5 text-xs font-semibold text-[#159A9C] whitespace-nowrap">
        <Waves className="w-3.5 h-3.5 shrink-0" />
        {normalized.replaceAll('_', ' ')}
      </span>
    );
  }

  // Inspection -> Amber #D97706
  if (
    ['INSPECTION', 'PENDING', 'PARTIAL_RETURN', 'PARTIALLY_PAID', 'HELD', 'ISSUED', 'PARTIALLY_REFUNDED'].includes(
      normalized,
    )
  ) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-[#D97706]/12 px-2 py-0.5 text-xs font-semibold text-[#D97706] whitespace-nowrap">
        <Clock className="w-3.5 h-3.5 shrink-0" />
        {normalized.replaceAll('_', ' ')}
      </span>
    );
  }

  // Maintenance -> Grey #64748B
  if (['MAINTENANCE', 'RETIRED', 'DISABLED', 'CANCELLED', 'REJECTED'].includes(normalized)) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-[#64748B]/12 px-2 py-0.5 text-xs font-semibold text-[#64748B] whitespace-nowrap">
        <Wrench className="w-3.5 h-3.5 shrink-0" />
        {normalized.replaceAll('_', ' ')}
      </span>
    );
  }

  // Damaged -> Red #DC2626
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-[#DC2626]/10 px-2 py-0.5 text-xs font-semibold text-[#DC2626] whitespace-nowrap">
      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
      {normalized.replaceAll('_', ' ')}
    </span>
  );
};

export const Modal: React.FC<{
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidthClass?: string;
  children: React.ReactNode;
}> = ({ open, onClose, title, subtitle, maxWidthClass = 'max-w-2xl', children }) => {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#123B50]/55 backdrop-blur-[2px] p-0 sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        className={cn(
          'w-full bg-white text-[#263238] rounded-t-2xl sm:rounded-xl border border-slate-200 shadow-xl max-h-[92dvh] flex flex-col overflow-hidden',
          maxWidthClass,
        )}
      >
        <div className="sm:hidden flex justify-center pt-2 pb-1 bg-[#F5F7F6]/60">
          <span className="h-1 w-10 rounded-full bg-slate-300" aria-hidden="true" />
        </div>
        <div className="flex items-start justify-between gap-3 px-4 sm:px-5 py-3.5 sm:py-4 border-b border-slate-200 bg-[#F5F7F6]/60 sm:rounded-t-xl shrink-0">
          <div className="min-w-0">
            <h3 className="text-base font-bold text-[#123B50] leading-snug">{title}</h3>
            {subtitle && <p className="text-xs text-slate-500 mt-0.5 break-words">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="min-w-[44px] min-h-[44px] sm:min-w-[40px] sm:min-h-[40px] shrink-0 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/70 hover:text-[#123B50]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-4 sm:p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-5 overflow-y-auto overscroll-contain">
          {children}
        </div>
      </div>
    </div>
  );
};

export const EmptyState: React.FC<{
  title: string;
  description: string;
  action?: React.ReactNode;
}> = ({ title, description, action }) => (
  <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
    <h4 className="text-sm font-semibold text-[#123B50]">{title}</h4>
    <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">{description}</p>
    {action && <div className="mt-4 flex justify-center">{action}</div>}
  </div>
);
