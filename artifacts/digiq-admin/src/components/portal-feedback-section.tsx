import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Loader2,
  MessageSquareHeart,
  Plus,
  RefreshCw,
  Star,
  Ticket,
  Trash2,
  XCircle,
} from 'lucide-react';
import { DigiQFeedbackModal } from '@/components/digiq-feedback-modal';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import {
  clinicFeedbackApi,
  doctorFeedbackApi,
  FeedbackApiError,
  patientFeedbackApi,
  type FeedbackModerationStatus,
  type FeedbackRole,
  type FeedbackSource,
  type PortalFeedbackItem,
  type PortalFeedbackSummary,
} from '@/lib/feedback-api';
import { cn } from '@/lib/utils';

interface PortalFeedbackSectionProps {
  role: FeedbackRole;
  theme?: 'teal' | 'royal' | 'doctor';
  contextLabel?: string | null;
  refreshSignal?: number;
  onUnauthorized?: () => void;
}

const EMPTY_SUMMARY: PortalFeedbackSummary = {
  total: 0,
  averageRating: null,
  approved: 0,
  pending: 0,
  rejected: 0,
};

const STATUS_META: Record<
  FeedbackModerationStatus,
  { label: string; className: string; icon: typeof CheckCircle2 }
> = {
  approved: {
    label: 'Approved',
    className: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    icon: CheckCircle2,
  },
  pending: {
    label: 'Pending Review',
    className: 'border-amber-200 bg-amber-50 text-amber-800',
    icon: Clock,
  },
  rejected: {
    label: 'Not Published',
    className: 'border-rose-200 bg-rose-50 text-rose-700',
    icon: XCircle,
  },
};

function formatSourceLabel(source: FeedbackSource): string {
  if (source === 'post_booking') return 'Post-Booking';
  if (source === 'daily_prompt') return 'Daily Check-In';
  return 'Portal';
}

function formatDateDisplay(iso: string | null): string {
  if (!iso) return 'Just now';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function PortalFeedbackSection({
  role,
  theme = 'teal',
  contextLabel = null,
  refreshSignal = 0,
  onUnauthorized,
}: PortalFeedbackSectionProps) {
  const { toast } = useToast();
  const [items, setItems] = useState<PortalFeedbackItem[]>([]);
  const [summary, setSummary] = useState<PortalFeedbackSummary>(EMPTY_SUMMARY);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PortalFeedbackItem | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadFeedback = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res =
          role === 'patient'
            ? await patientFeedbackApi.list()
            : role === 'clinic'
              ? await clinicFeedbackApi.list()
              : await doctorFeedbackApi.list();
        setItems(res.items);
        setSummary(res.summary ?? EMPTY_SUMMARY);
      } catch (err) {
        if (err instanceof FeedbackApiError && err.status === 401) {
          onUnauthorized?.();
          return;
        }
        setError(err instanceof Error ? err.message : 'Could not load your feedback.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [role, onUnauthorized],
  );

  useEffect(() => {
    loadFeedback(false);
  }, [loadFeedback]);

  useEffect(() => {
    if (refreshSignal > 0) {
      loadFeedback(true);
    }
  }, [refreshSignal, loadFeedback]);

  const handleSubmitFeedback = async (payload: { rating: number; comment: string | null }) => {
    const res =
      role === 'patient'
        ? await patientFeedbackApi.create({
            rating: payload.rating,
            comment: payload.comment,
            source: 'portal',
          })
        : role === 'clinic'
          ? await clinicFeedbackApi.create({
              rating: payload.rating,
              comment: payload.comment,
              source: 'portal',
            })
          : await doctorFeedbackApi.create({
              rating: payload.rating,
              comment: payload.comment,
              source: 'portal',
            });

    toast({
      title: 'Feedback submitted',
      description: res.message || 'Thank you for sharing your feedback with DigiQ.',
    });
    await loadFeedback(true);
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    const targetId = pendingDelete.id;
    setDeletingId(targetId);
    setError(null);
    try {
      if (role === 'patient') {
        await patientFeedbackApi.remove(targetId);
      } else if (role === 'clinic') {
        await clinicFeedbackApi.remove(targetId);
      } else {
        await doctorFeedbackApi.remove(targetId);
      }
      setPendingDelete(null);
      toast({
        title: 'Feedback removed',
        description: 'Your review has been deleted.',
      });
      await loadFeedback(true);
    } catch (err) {
      if (err instanceof FeedbackApiError && err.status === 401) {
        onUnauthorized?.();
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to remove this feedback.');
    } finally {
      setDeletingId(null);
    }
  };

  const surfaceClass =
    theme === 'doctor'
      ? 'rounded-2xl border border-[#DCE6F7] bg-white shadow-xs'
      : 'portal-glass-panel rounded-2xl';

  const primaryBtnClass =
    theme === 'teal'
      ? 'bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-white hover:opacity-95'
      : 'bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-white hover:opacity-95';

  const headingCopy =
    role === 'clinic'
      ? {
          title: 'Clinic Feedback & Reviews',
          subtitle:
            'Share how DigiQ supports your reception, doctors, and patient flow — and manage your submitted ratings.',
        }
      : role === 'doctor'
        ? {
            title: 'Doctor Feedback & Reviews',
            subtitle:
              'Rate your DigiQ OPD queue and schedule experience and keep track of your submitted reviews.',
          }
        : {
            title: 'My DigiQ Feedback',
            subtitle:
              'View your submitted ratings and comments, check approval status, or share a new review anytime.',
          };

  return (
    <div className="space-y-5" data-testid={`portal-feedback-section-${role}`}>
      {/* Header Bar */}
      <section className={cn(surfaceClass, 'p-4 sm:p-5')}>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            <div
              className={cn(
                'grid h-11 w-11 shrink-0 place-items-center rounded-xl text-white shadow-xs',
                theme === 'teal'
                  ? 'bg-gradient-to-br from-[#063647] via-[#087DE5] to-[#12BFD0]'
                  : 'bg-gradient-to-br from-[#172C83] via-[#315CEB] to-[#087DE5]',
              )}
            >
              <MessageSquareHeart className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-extrabold tracking-tight text-[#172B4D] sm:text-lg">
                {headingCopy.title}
              </h2>
              <p className="mt-0.5 text-xs text-[#5F6F86]">{headingCopy.subtitle}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={refreshing}
              onClick={() => loadFeedback(true)}
              className="h-9 flex-1 rounded-xl border-[#DCE6F7] bg-white/85 text-xs font-semibold text-[#172C83] hover:bg-white sm:flex-none"
              data-testid="button-refresh-feedback"
            >
              <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', refreshing && 'animate-spin')} />
              Refresh
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => setModalOpen(true)}
              className={cn('h-9 flex-1 rounded-xl px-4 text-xs font-bold shadow-xs sm:flex-none', primaryBtnClass)}
              data-testid="button-add-feedback"
            >
              <Plus className="mr-1.5 h-3.5 w-3.5" />
              Add Feedback
            </Button>
          </div>
        </div>

        {/* Summary Strip */}
        <div
          className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-4 sm:gap-3"
          data-testid="feedback-summary-grid"
        >
          <div className="min-w-0 rounded-xl border border-[#E4EDF9] bg-[#F8FBFF]/80 p-3 sm:p-3.5">
            <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#64748B] sm:text-[11px]">
              Total Reviews
            </div>
            <div
              className="mt-1 text-2xl font-black text-[#172B4D]"
              data-testid="feedback-summary-total"
            >
              {summary.total}
            </div>
          </div>

          <div className="min-w-0 rounded-xl border border-amber-200/80 bg-amber-50/55 p-3 sm:p-3.5">
            <div className="text-[10.5px] font-bold uppercase tracking-wider text-amber-800 sm:text-[11px]">
              Average Rating
            </div>
            <div
              className="mt-1 flex items-center gap-1.5 text-2xl font-black text-[#172B4D]"
              data-testid="feedback-summary-average"
            >
              <span>{summary.averageRating != null ? summary.averageRating.toFixed(1) : '—'}</span>
              {summary.averageRating != null && (
                <Star className="h-4.5 w-4.5 shrink-0 fill-amber-400 text-amber-400" />
              )}
            </div>
          </div>

          <div className="min-w-0 rounded-xl border border-emerald-200/80 bg-emerald-50/55 p-3 sm:p-3.5">
            <div className="text-[10.5px] font-bold uppercase tracking-wider text-emerald-800 sm:text-[11px]">
              Approved
            </div>
            <div
              className="mt-1 text-2xl font-black text-emerald-800"
              data-testid="feedback-summary-approved"
            >
              {summary.approved}
            </div>
          </div>

          <div className="min-w-0 rounded-xl border border-sky-200/80 bg-sky-50/55 p-3 sm:p-3.5">
            <div className="text-[10.5px] font-bold uppercase tracking-wider text-sky-800 sm:text-[11px]">
              Pending Review
            </div>
            <div
              className="mt-1 text-2xl font-black text-sky-900"
              data-testid="feedback-summary-pending"
            >
              {summary.pending}
            </div>
          </div>
        </div>
      </section>

      {error && (
        <div
          className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700"
          data-testid="feedback-section-error"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}

      {/* Feedback List */}
      <section className={cn(surfaceClass, 'p-4 sm:p-5')}>
        <div className="mb-4 flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-extrabold text-[#172B4D]">Your Submitted Feedback</h3>
            <p className="text-xs text-[#5F6F86]">
              Approved reviews may be featured on the DigiQ website. You can remove any of your
              entries at any time.
            </p>
          </div>
        </div>

        {loading ? (
          <div className="flex flex-col items-center justify-center py-12 text-xs text-[#718096]">
            <Loader2 className="mb-2.5 h-6 w-6 animate-spin text-[#087DE5]" />
            Loading your feedback...
          </div>
        ) : items.length === 0 ? (
          <div
            className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#CBE0F5] bg-[#F8FBFF]/75 px-5 py-12 text-center"
            data-testid="feedback-empty-state"
          >
            <div className="grid h-12 w-12 place-items-center rounded-2xl bg-[#EAF3FF] text-[#315CEB]">
              <Star className="h-6 w-6" />
            </div>
            <h4 className="mt-3 text-sm font-extrabold text-[#172B4D]">
              You haven&apos;t shared feedback yet
            </h4>
            <p className="mt-1 max-w-sm text-xs text-[#5F6F86]">
              Tell us how DigiQ is working for you. Your rating and comments help us improve the
              experience for everyone.
            </p>
            <Button
              type="button"
              size="sm"
              onClick={() => setModalOpen(true)}
              className={cn('mt-4 h-9 rounded-xl px-4 text-xs font-bold shadow-xs', primaryBtnClass)}
              data-testid="button-empty-add-feedback"
            >
              <Plus className="mr-1.5 h-3.5 w-3.5" />
              Share Your First Review
            </Button>
          </div>
        ) : (
          <div className="space-y-3" data-testid="feedback-list">
            {items.map((item) => {
              const statusMeta = STATUS_META[item.moderationStatus] ?? STATUS_META.pending;
              const StatusIcon = statusMeta.icon;
              return (
                <article
                  key={item.id}
                  className="rounded-2xl border border-[#DCE8F7] bg-white/95 p-4 shadow-2xs transition-colors hover:border-[#BFD7F5]"
                  data-testid={`feedback-card-${item.id}`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                      {/* Stars */}
                      <div
                        className="inline-flex items-center gap-0.5 rounded-xl border border-amber-200/80 bg-amber-50/75 px-2.5 py-1"
                        aria-label={`Rated ${item.rating} out of 5 stars`}
                      >
                        {[1, 2, 3, 4, 5].map((star) => (
                          <Star
                            key={star}
                            className={cn(
                              'h-3.5 w-3.5',
                              star <= item.rating
                                ? 'fill-amber-400 text-amber-400'
                                : 'fill-transparent text-amber-200',
                            )}
                          />
                        ))}
                        <span className="ml-1 text-xs font-extrabold text-amber-900">
                          {item.rating}.0
                        </span>
                      </div>

                      {/* Approval status badge */}
                      <span
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold',
                          statusMeta.className,
                        )}
                        data-testid={`feedback-status-${item.id}`}
                      >
                        <StatusIcon className="h-3 w-3" />
                        {statusMeta.label}
                      </span>

                      <span className="rounded-full bg-[#F1F5FB] px-2.5 py-0.5 text-[10.5px] font-semibold text-[#526B94]">
                        {formatSourceLabel(item.source)}
                      </span>
                    </div>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={deletingId === item.id}
                      onClick={() => setPendingDelete(item)}
                      className="h-8 rounded-lg border-rose-200 px-2.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 hover:text-rose-800"
                      data-testid={`button-remove-feedback-${item.id}`}
                    >
                      {deletingId === item.id ? (
                        <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="mr-1 h-3.5 w-3.5" />
                      )}
                      Remove
                    </Button>
                  </div>

                  {/* Comment body */}
                  <div className="mt-3 min-w-0">
                    {item.comment ? (
                      <p className="break-words whitespace-pre-line text-sm leading-relaxed text-[#172B4D]">
                        {item.comment}
                      </p>
                    ) : (
                      <p className="text-xs italic text-[#718096]">
                        Rating only — no written comment added.
                      </p>
                    )}
                  </div>

                  {/* Metadata footer */}
                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-[#EEF3FA] pt-2.5 text-[11.5px] text-[#5F6F86]">
                    <span className="inline-flex shrink-0 items-center gap-1">
                      <Calendar className="h-3.5 w-3.5 text-[#718096]" />
                      {formatDateDisplay(item.createdAt)}
                    </span>
                    {item.clinicName && (
                      <span className="inline-flex min-w-0 items-center gap-1 break-words">
                        <Building2 className="h-3.5 w-3.5 shrink-0 text-[#718096]" />
                        <span className="break-words">
                          {item.clinicName}
                          {item.branchName ? ` · ${item.branchName}` : ''}
                        </span>
                      </span>
                    )}
                    {item.bookingTokenCode && (
                      <span className="inline-flex items-center gap-1 break-all font-mono font-semibold text-[#172C83]">
                        <Ticket className="h-3.5 w-3.5 shrink-0 text-[#087DE5]" />
                        Token {item.bookingTokenCode}
                      </span>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Animated Feedback Modal */}
      <DigiQFeedbackModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        role={role}
        contextLabel={contextLabel}
        dismissLabel="Cancel"
        onSubmit={handleSubmitFeedback}
      />

      {/* Delete Confirmation Dialog */}
      <AlertDialog
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => {
          if (!open && !deletingId) setPendingDelete(null);
        }}
      >
        <AlertDialogContent className="rounded-2xl border-[#DCE6F7] sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-[#172B4D]">Remove this feedback?</AlertDialogTitle>
            <AlertDialogDescription className="text-xs text-[#5F6F86]">
              This will permanently remove your {pendingDelete?.rating}-star review from your
              feedback list and from DigiQ.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={Boolean(deletingId)}
              className="rounded-xl text-xs font-semibold"
            >
              Keep Feedback
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={Boolean(deletingId)}
              onClick={(e) => {
                e.preventDefault();
                handleConfirmDelete();
              }}
              className="rounded-xl bg-rose-600 text-xs font-semibold text-white hover:bg-rose-700"
              data-testid="button-confirm-remove-feedback"
            >
              {deletingId ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  Removing...
                </>
              ) : (
                'Remove Feedback'
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
