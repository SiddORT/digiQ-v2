import { useState, type FormEvent } from 'react';
import {
  Building2,
  CheckCircle2,
  DoorOpen,
  Edit3,
  Hash,
  Loader2,
  MapPin,
  Plus,
  Power,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  clinicApi,
  type ClinicBranch,
  type ClinicMeResponse,
  type ClinicOpdRoom,
  type OpdRoomPayload,
} from '@/lib/clinic-api';
import { EmptyState, Panel, StatusPill } from '@/components/kit';
import { useToast } from '@/hooks/use-toast';

interface ClinicOpdRoomsPanelProps {
  me: ClinicMeResponse;
  branches: ClinicBranch[];
  rooms: ClinicOpdRoom[];
  loadingRooms: boolean;
  onRoomsChanged: () => Promise<void>;
  onProfileChanged: () => Promise<void>;
}

const ROOM_CODE_PATTERN = /^[A-Z]{1,2}$/;

function indexToRoomLetterCode(index: number): string {
  const chars: string[] = [];
  // Skip index 26 ("AA") so rollover after Z starts at AB, AC, AD, ...
  let n = index >= 26 ? index + 2 : index + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    n = Math.floor((n - 1) / 26);
    chars.push(String.fromCharCode(65 + rem));
  }
  return chars.reverse().join('');
}

function generateNextSequentialRoomCode(existingCodes: Set<string>): string {
  let index = 0;
  while (true) {
    const candidate = indexToRoomLetterCode(index);
    if (!existingCodes.has(candidate)) {
      return candidate;
    }
    index += 1;
  }
}

export function formatRoomTokenPreview(roomCode: string | null | undefined, sampleNumber = 1): string {
  const prefix = (roomCode ?? '').trim().toUpperCase().replace(/\s+/g, '') || 'T';
  return /\d$/.test(prefix) ? `${prefix}-${sampleNumber}` : `${prefix}${sampleNumber}`;
}

interface RoomFormState {
  roomName: string;
  roomCode: string;
  floorOrWing: string;
  notes: string;
  branchId: string;
  status: 'active' | 'inactive';
}

const EMPTY_ROOM_FORM: RoomFormState = {
  roomName: '',
  roomCode: '',
  floorOrWing: '',
  notes: '',
  branchId: '',
  status: 'active',
};

export function ClinicOpdRoomsPanel({
  me,
  branches,
  rooms,
  loadingRooms,
  onRoomsChanged,
}: ClinicOpdRoomsPanelProps) {
  const { toast } = useToast();
  const isGroup = me.clinic.clinicType === 'group';
  const isBranchSession = me.sessionScope === 'branch' && Boolean(me.branch);

  // Branch filter for group admins
  const [branchFilter, setBranchFilter] = useState<string>('all');

  // Room create/edit dialog state
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingRoom, setEditingRoom] = useState<ClinicOpdRoom | null>(null);
  const [form, setForm] = useState<RoomFormState>(EMPTY_ROOM_FORM);
  const [roomCodeManuallyEdited, setRoomCodeManuallyEdited] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [savingRoom, setSavingRoom] = useState(false);
  const [togglingRoomId, setTogglingRoomId] = useState<string | null>(null);

  function getExistingRoomCodesInScope(targetBranchId: string, excludeRoomId?: string): Set<string> {
    const effectiveBranchId = isBranchSession && me.branch
      ? me.branch.id
      : isGroup
        ? (targetBranchId || null)
        : null;

    const codes = new Set<string>();
    for (const r of rooms) {
      if (excludeRoomId && r.id === excludeRoomId) continue;
      const roomBranchId = r.branchId ?? null;
      if (roomBranchId !== effectiveBranchId) continue;
      const code = r.roomCode?.trim().toUpperCase();
      if (code) codes.add(code);
    }
    return codes;
  }

  const visibleRooms = rooms.filter((r) => {
    if (!isGroup || isBranchSession || branchFilter === 'all') return true;
    return r.branchId === branchFilter;
  });

  function openAddRoom() {
    setEditingRoom(null);
    const defaultBranchId = isBranchSession && me.branch
      ? me.branch.id
      : isGroup
        ? (branchFilter !== 'all'
            ? branchFilter
            : (branches.find((b) => b.isPrimary)?.id ?? branches[0]?.id ?? ''))
        : '';
    const nextCode = generateNextSequentialRoomCode(getExistingRoomCodesInScope(defaultBranchId));
    setForm({
      ...EMPTY_ROOM_FORM,
      branchId: defaultBranchId,
      roomCode: nextCode,
    });
    setRoomCodeManuallyEdited(false);
    setFormError(null);
    setDialogOpen(true);
  }

  function openEditRoom(room: ClinicOpdRoom) {
    setEditingRoom(room);
    setForm({
      roomName: room.roomName,
      roomCode: room.roomCode ?? '',
      floorOrWing: room.floorOrWing ?? '',
      notes: room.notes ?? '',
      branchId: room.branchId ?? '',
      status: room.status,
    });
    setRoomCodeManuallyEdited(true);
    setFormError(null);
    setDialogOpen(true);
  }

  async function handleSaveRoom(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!form.roomName.trim()) {
      setFormError('Room name is required (e.g., Room 101 or Cabin B).');
      return;
    }
    const cleanedCode = form.roomCode.trim().toUpperCase();
    if (cleanedCode && !ROOM_CODE_PATTERN.test(cleanedCode)) {
      setFormError(
        'Room prefix must be 1 to 2 uppercase letters (A-Z or AB-ZZ). Digits and symbols are not allowed.',
      );
      return;
    }
    const targetBranchId =
      isBranchSession && me.branch
        ? me.branch.id
        : isGroup
          ? (form.branchId || null)
          : null;
    if (cleanedCode) {
      const existingCodes = getExistingRoomCodesInScope(targetBranchId ?? '', editingRoom?.id);
      if (existingCodes.has(cleanedCode)) {
        setFormError(`Room prefix '${cleanedCode}' is already used by another OPD room.`);
        return;
      }
    }
    const payload: OpdRoomPayload = {
      roomName: form.roomName.trim(),
      roomCode: cleanedCode || null,
      floorOrWing: form.floorOrWing.trim() || null,
      notes: form.notes.trim() || null,
      branchId: targetBranchId,
      status: form.status,
    };

    setSavingRoom(true);
    try {
      if (editingRoom) {
        await clinicApi.updateRoom(editingRoom.id, payload);
        toast({
          title: 'OPD room updated',
          description: `${payload.roomName} has been updated.`,
        });
      } else {
        await clinicApi.createRoom(payload);
        toast({
          title: 'OPD room created',
          description: `${payload.roomName} is ready to assign to doctor slots.`,
        });
      }
      setDialogOpen(false);
      await onRoomsChanged();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save OPD room.');
    } finally {
      setSavingRoom(false);
    }
  }

  async function handleToggleStatus(room: ClinicOpdRoom) {
    const nextStatus = room.status === 'active' ? 'inactive' : 'active';
    setTogglingRoomId(room.id);
    try {
      await clinicApi.updateRoomStatus(room.id, nextStatus);
      toast({
        title: nextStatus === 'active' ? 'Room activated' : 'Room deactivated',
        description: `${room.roomName} is now ${nextStatus}.`,
      });
      await onRoomsChanged();
    } catch (err) {
      toast({
        title: 'Unable to update room status',
        description: err instanceof Error ? err.message : 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setTogglingRoomId(null);
    }
  }

  const activeRoomsWithCodes = visibleRooms.filter((r) => r.status === 'active' && r.roomCode?.trim());
  const sampleTokenPreviews =
    activeRoomsWithCodes.length > 0
      ? activeRoomsWithCodes.slice(0, 3).map((r) => formatRoomTokenPreview(r.roomCode, 1))
      : ['A1', 'B1'];

  return (
    <div className="space-y-6" data-testid="clinic-opd-rooms-panel">
      {/* Room-Based Token Format Overview Card */}
      <Panel
        title="Room-Based Queue Tokens"
        subtitle="Each OPD room issues short, easy-to-read daily tokens using its room code (for example, A1, A2, B1). Numbering continues across slots in the same room and resets automatically each day."
        actions={
          <span
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#DCE6F7] bg-[#EAF3FF] px-3 py-1.5 font-mono text-xs font-extrabold text-[#172C83]"
            data-testid="room-token-format-sample"
          >
            <Hash className="h-3.5 w-3.5 text-[#315CEB]" />
            Sample: {sampleTokenPreviews.join(', ')}
          </span>
        }
      >
        <div className="grid gap-3 p-4 sm:grid-cols-3 sm:p-5">
          <div className="rounded-xl border border-[#E2EAF7] bg-[#F7FAFF] px-3.5 py-2.5">
            <div className="text-[11px] font-bold uppercase tracking-wide text-[#5F6F86]">
              Sequential Letter Prefixes
            </div>
            <p className="mt-1 text-xs text-[#172B4D]">
              New rooms default to <span className="font-mono font-bold text-[#172C83]">A–Z</span>, then{' '}
              <span className="font-mono font-bold text-[#172C83]">AB, AC…</span> so tokens stay short (
              <span className="font-mono font-bold text-[#172C83]">A1, B1</span>).
            </p>
          </div>
          <div className="rounded-xl border border-[#E2EAF7] bg-[#F7FAFF] px-3.5 py-2.5">
            <div className="text-[11px] font-bold uppercase tracking-wide text-[#5F6F86]">
              Editable Letter Prefixes
            </div>
            <p className="mt-1 text-xs text-[#172B4D]">
              Edit any room prefix to an unused 1–2 letter code (<span className="font-mono font-bold text-[#172C83]">A–Z</span> or{' '}
              <span className="font-mono font-bold text-[#172C83]">AB–ZZ</span>). Existing tokens stay readable.
            </p>
          </div>
          <div className="rounded-xl border border-[#E2EAF7] bg-[#F7FAFF] px-3.5 py-2.5">
            <div className="text-[11px] font-bold uppercase tracking-wide text-[#5F6F86]">
              Unassigned Room Fallback
            </div>
            <p className="mt-1 text-xs text-[#172B4D]">
              Slots without an assigned OPD room automatically issue <span className="font-mono font-bold text-[#172C83]">T1, T2…</span> per day.
            </p>
          </div>
        </div>
      </Panel>

      {/* OPD Rooms List Card */}
      <Panel
        title="OPD Consultation Rooms"
        subtitle="Create rooms or cabins (e.g., Room 101, Cabin B) and assign them to doctor weekly slots to prevent double-booking."
        actions={
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            {isGroup && !isBranchSession && branches.length > 0 && (
              <Select value={branchFilter} onValueChange={setBranchFilter}>
                <SelectTrigger className="h-9 w-full rounded-xl border-[#DCE6F7] bg-white text-xs font-semibold sm:w-[180px]">
                  <SelectValue placeholder="All branches" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Branches ({rooms.length})</SelectItem>
                  {branches.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.branchName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Button
              type="button"
              size="sm"
              onClick={openAddRoom}
              className="h-9 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-xs font-bold text-white hover:opacity-95"
              data-testid="button-add-opd-room"
            >
              <Plus className="mr-1.5 h-3.5 w-3.5" />
              Add OPD Room
            </Button>
          </div>
        }
      >
        <div className="p-5">
          {loadingRooms ? (
            <div className="flex items-center justify-center py-10 text-xs text-[#718096]">
              <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#315CEB]" />
              Loading OPD rooms...
            </div>
          ) : visibleRooms.length === 0 ? (
            <EmptyState
              icon={<DoorOpen className="h-5 w-5" />}
              title="No OPD rooms configured yet"
              description="Add consultation rooms like Room 101 or Cabin B so you can run concurrent OPDs without room clashes."
            />
          ) : (
            <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              {visibleRooms.map((room) => (
                <div
                  key={room.id}
                  className="portal-glass-tile flex flex-col justify-between rounded-2xl border border-[#E2EAF7] bg-white/85 p-4 transition-shadow hover:shadow-sm"
                  data-testid={`opd-room-card-${room.id}`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#EAF3FF] text-[#172C83]">
                          <DoorOpen className="h-4 w-4" />
                        </div>
                        <div>
                          <div className="text-sm font-extrabold text-[#172B4D]">
                            {room.roomName}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                            {room.roomCode && (
                              <span className="font-mono text-[11px] font-bold text-[#315CEB]">
                                Code: {room.roomCode}
                              </span>
                            )}
                            <span
                              className="inline-flex items-center rounded-md border border-[#DCE6F7] bg-[#EAF3FF] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#172C83]"
                              data-testid={`opd-room-token-preview-${room.id}`}
                            >
                              Tokens: {formatRoomTokenPreview(room.roomCode, 1)}, {formatRoomTokenPreview(room.roomCode, 2)}
                            </span>
                          </div>
                        </div>
                      </div>
                      <StatusPill tone={room.status === 'active' ? 'success' : 'expired'}>
                        {room.status === 'active' ? 'Active' : 'Inactive'}
                      </StatusPill>
                    </div>

                    <div className="mt-3 space-y-1 text-xs text-[#5F6F86]">
                      {room.floorOrWing && (
                        <div className="flex items-center gap-1.5">
                          <MapPin className="h-3.5 w-3.5 text-[#315CEB]" />
                          <span>{room.floorOrWing}</span>
                        </div>
                      )}
                      {isGroup && room.branchName && (
                        <div className="flex items-center gap-1.5">
                          <Building2 className="h-3.5 w-3.5 text-[#315CEB]" />
                          <span>{room.branchName}</span>
                        </div>
                      )}
                      {room.notes && (
                        <p className="line-clamp-2 text-[11px] text-[#718096]">{room.notes}</p>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#EEF3FB] pt-3">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => openEditRoom(room)}
                      className="h-8 flex-1 rounded-lg border-[#DCE6F7] text-xs font-semibold text-[#172C83]"
                      data-testid={`button-edit-room-${room.id}`}
                    >
                      <Edit3 className="mr-1.5 h-3.5 w-3.5" />
                      Edit
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={togglingRoomId === room.id}
                      onClick={() => handleToggleStatus(room)}
                      className="h-8 rounded-lg border-[#DCE6F7] px-2.5 text-xs font-semibold text-[#4A5975]"
                      data-testid={`button-toggle-room-${room.id}`}
                    >
                      {togglingRoomId === room.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : room.status === 'active' ? (
                        <>
                          <Power className="mr-1 h-3.5 w-3.5 text-rose-500" />
                          Deactivate
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="mr-1 h-3.5 w-3.5 text-emerald-600" />
                          Activate
                        </>
                      )}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Panel>

      {/* Add / Edit Room Modal */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{editingRoom ? 'Edit OPD Room' : 'Add OPD Room'}</DialogTitle>
            <DialogDescription>
              Assign rooms to doctor consultation slots so concurrent OPDs stay organized without double-booking.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveRoom} className="space-y-4">
            {isGroup && !isBranchSession && branches.length > 0 && (
              <div className="space-y-1.5">
                <Label className="text-xs font-bold">Clinic Branch *</Label>
                <Select
                  value={form.branchId}
                  onValueChange={(v) =>
                    setForm((f) => ({
                      ...f,
                      branchId: v,
                      roomCode:
                        !editingRoom && !roomCodeManuallyEdited
                          ? generateNextSequentialRoomCode(getExistingRoomCodesInScope(v))
                          : f.roomCode,
                    }))
                  }
                >
                  <SelectTrigger className="h-10 rounded-xl">
                    <SelectValue placeholder="Select branch" />
                  </SelectTrigger>
                  <SelectContent>
                    {branches.map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.branchName} ({b.city})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="opd-room-name" className="text-xs font-bold">
                  Room Name *
                </Label>
                <Input
                  id="opd-room-name"
                  required
                  value={form.roomName}
                  onChange={(e) => {
                    const nextName = e.target.value;
                    setForm((f) => ({
                      ...f,
                      roomName: nextName,
                    }));
                  }}
                  placeholder="e.g. Room 101, Cabin B"
                  className="h-10 rounded-xl"
                  data-testid="input-opd-room-name"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="opd-room-code" className="text-xs font-bold">
                  Room Prefix (Auto-assigned)
                </Label>
                <Input
                  id="opd-room-code"
                  value={form.roomCode}
                  onChange={(e) => {
                    setRoomCodeManuallyEdited(true);
                    const sanitized = e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2);
                    setForm((f) => ({ ...f, roomCode: sanitized }));
                  }}
                  maxLength={2}
                  placeholder="e.g. A, B, AB"
                  className="h-10 rounded-xl font-mono uppercase"
                  data-testid="input-opd-room-code"
                />
                <p className="text-[11px] text-slate-500">
                  1–2 uppercase letters only (A–Z, then AB, AC…). Tokens preview:{' '}
                  <span className="font-mono font-semibold text-[#172C83]">
                    {formatRoomTokenPreview(form.roomCode, 1)}, {formatRoomTokenPreview(form.roomCode, 2)}
                  </span>
                  .
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="opd-room-floor" className="text-xs font-bold">
                Floor / Wing (Optional)
              </Label>
              <Input
                id="opd-room-floor"
                value={form.floorOrWing}
                onChange={(e) => setForm((f) => ({ ...f, floorOrWing: e.target.value }))}
                placeholder="e.g. Ground Floor, East Wing"
                className="h-10 rounded-xl"
                data-testid="input-opd-room-floor"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="opd-room-notes" className="text-xs font-bold">
                Notes (Optional)
              </Label>
              <Input
                id="opd-room-notes"
                value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                placeholder="e.g. Pediatrics examination cabin"
                className="h-10 rounded-xl"
                data-testid="input-opd-room-notes"
              />
            </div>

            {formError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
                {formError}
              </div>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setDialogOpen(false)}
                className="rounded-xl"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={savingRoom}
                className="rounded-xl bg-[#172C83] text-white hover:bg-[#172C83]/90"
                data-testid="button-submit-opd-room"
              >
                {savingRoom && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                {editingRoom ? 'Save Changes' : 'Create Room'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
