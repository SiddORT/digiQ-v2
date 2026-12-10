import { useEffect, useState, type FormEvent } from 'react';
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
  Save,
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

const MAX_AUTO_ROOM_CODE_LEN = 12;

function deriveBaseRoomCode(roomName: string): string {
  const words = roomName.toUpperCase().match(/[A-Z0-9]+/g) ?? [];
  if (words.length === 0) {
    return 'RM';
  }
  if (words.length === 1) {
    const word = words[0];
    if (/^\d+$/.test(word)) {
      return `R${word}`.slice(0, MAX_AUTO_ROOM_CODE_LEN);
    }
    if (/\d/.test(word)) {
      return word.slice(0, MAX_AUTO_ROOM_CODE_LEN);
    }
    return (word.length <= 4 ? word : word.slice(0, 3)).slice(0, MAX_AUTO_ROOM_CODE_LEN);
  }
  const code = words
    .map((w) => (/\d/.test(w) ? w : w[0]))
    .join('')
    .slice(0, MAX_AUTO_ROOM_CODE_LEN);
  return code || 'RM';
}

function generateUniqueRoomCode(roomName: string, existingCodes: Set<string>): string {
  const base = deriveBaseRoomCode(roomName);
  if (!existingCodes.has(base)) {
    return base;
  }
  let counter = 2;
  while (true) {
    const suffix = String(counter);
    const candidate = `${base.slice(0, MAX_AUTO_ROOM_CODE_LEN - suffix.length)}${suffix}`;
    if (!existingCodes.has(candidate)) {
      return candidate;
    }
    counter += 1;
  }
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
  onProfileChanged,
}: ClinicOpdRoomsPanelProps) {
  const { toast } = useToast();
  const isGroup = me.clinic.clinicType === 'group';
  const isBranchSession = me.sessionScope === 'branch' && Boolean(me.branch);

  // Token prefix settings
  const currentPrefix = isBranchSession
    ? (me.branch?.tokenPrefix ?? '')
    : (me.clinic.tokenPrefix ?? '');
  const effectivePrefix = isBranchSession
    ? (me.branch?.effectiveTokenPrefix ?? 'BRN')
    : (me.clinic.effectiveTokenPrefix ?? 'CLN');

  const [prefixInput, setPrefixInput] = useState(currentPrefix);
  const [savingPrefix, setSavingPrefix] = useState(false);
  const [prefixError, setPrefixError] = useState<string | null>(null);

  useEffect(() => {
    setPrefixInput(currentPrefix);
  }, [currentPrefix]);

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
    setForm({
      ...EMPTY_ROOM_FORM,
      branchId: defaultBranchId,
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

  async function handleSavePrefix(e: FormEvent) {
    e.preventDefault();
    setPrefixError(null);
    setSavingPrefix(true);
    try {
      const res = await clinicApi.updateProfile({
        tokenPrefix: prefixInput.trim() ? prefixInput.trim().toUpperCase() : null,
      });
      toast({
        title: 'Token prefix saved',
        description: res.message,
      });
      await onProfileChanged();
    } catch (err) {
      setPrefixError(err instanceof Error ? err.message : 'Unable to save token prefix.');
    } finally {
      setSavingPrefix(false);
    }
  }

  async function handleSaveRoom(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!form.roomName.trim()) {
      setFormError('Room name is required (e.g., Room 101 or Cabin B).');
      return;
    }
    const payload: OpdRoomPayload = {
      roomName: form.roomName.trim(),
      roomCode: form.roomCode.trim() ? form.roomCode.trim().toUpperCase() : null,
      floorOrWing: form.floorOrWing.trim() || null,
      notes: form.notes.trim() || null,
      branchId: isBranchSession && me.branch
        ? me.branch.id
        : isGroup
          ? (form.branchId || null)
          : null,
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

  return (
    <div className="space-y-6" data-testid="clinic-opd-rooms-panel">
      {/* Clinic / Branch Short Token Code Card */}
      <Panel
        title={isBranchSession ? 'Branch Token Short Code' : 'Clinic Token Short Code'}
        subtitle="Used as the prefix on every newly issued queue token (for example, CLN-DR-01). Leave blank to auto-derive cleanly from the clinic name."
        actions={
          <span className="inline-flex items-center gap-1.5 rounded-xl border border-[#DCE6F7] bg-[#EAF3FF] px-3 py-1.5 font-mono text-xs font-extrabold text-[#172C83]">
            <Hash className="h-3.5 w-3.5 text-[#315CEB]" />
            Sample: {effectivePrefix}-DR-01
          </span>
        }
      >
        <form onSubmit={handleSavePrefix} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-end sm:p-5">
          <div className="w-full flex-1 space-y-1.5 sm:max-w-xs">
            <Label htmlFor="clinic-token-prefix" className="text-xs font-bold text-[#172B4D]">
              {isBranchSession ? 'Branch Short Code (2–6 letters/digits)' : 'Clinic Short Code (2–6 letters/digits)'}
            </Label>
            <Input
              id="clinic-token-prefix"
              value={prefixInput}
              onChange={(e) => setPrefixInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))}
              placeholder={`Auto: ${effectivePrefix}`}
              maxLength={6}
              className="h-10 rounded-xl font-mono text-sm uppercase tracking-wider"
              data-testid="input-clinic-token-prefix"
            />
          </div>
          <Button
            type="submit"
            disabled={savingPrefix}
            className="h-10 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-5 text-xs font-bold text-white hover:opacity-95"
            data-testid="button-save-clinic-token-prefix"
          >
            {savingPrefix ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="mr-1.5 h-3.5 w-3.5" />
            )}
            Save Short Code
          </Button>
          {prefixError && (
            <p className="text-xs font-medium text-rose-600" role="alert">
              {prefixError}
            </p>
          )}
        </form>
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
                          {room.roomCode && (
                            <span className="font-mono text-[11px] font-bold text-[#315CEB]">
                              Code: {room.roomCode}
                            </span>
                          )}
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
                          ? f.roomName.trim()
                            ? generateUniqueRoomCode(f.roomName, getExistingRoomCodesInScope(v))
                            : ''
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
                      roomCode:
                        !editingRoom && !roomCodeManuallyEdited
                          ? nextName.trim()
                            ? generateUniqueRoomCode(nextName, getExistingRoomCodesInScope(f.branchId))
                            : ''
                          : f.roomCode,
                    }));
                  }}
                  placeholder="e.g. Room 101, Cabin B"
                  className="h-10 rounded-xl"
                  data-testid="input-opd-room-name"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="opd-room-code" className="text-xs font-bold">
                  Short Code (Auto-generated)
                </Label>
                <Input
                  id="opd-room-code"
                  value={form.roomCode}
                  onChange={(e) => {
                    setRoomCodeManuallyEdited(true);
                    setForm((f) => ({ ...f, roomCode: e.target.value.toUpperCase().slice(0, 12) }));
                  }}
                  placeholder="Auto-filled (e.g. R101)"
                  className="h-10 rounded-xl font-mono uppercase"
                  data-testid="input-opd-room-code"
                />
                <p className="text-[11px] text-slate-500">
                  Auto-filled from room name; edit anytime.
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
