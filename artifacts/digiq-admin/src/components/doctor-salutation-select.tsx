import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  DOCTOR_SALUTATIONS,
  NO_SALUTATION_VALUE,
  salutationToSelectValue,
  selectValueToSalutation,
} from '@/lib/doctor-name';
import { cn } from '@/lib/utils';

interface DoctorSalutationSelectProps {
  id?: string;
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  disabled?: boolean;
  className?: string;
  testId?: string;
}

export function DoctorSalutationSelect({
  id,
  value,
  onChange,
  disabled,
  className,
  testId = 'select-doctor-salutation',
}: DoctorSalutationSelectProps) {
  return (
    <Select
      value={salutationToSelectValue(value)}
      onValueChange={(next) => onChange(selectValueToSalutation(next))}
      disabled={disabled}
    >
      <SelectTrigger
        id={id}
        className={cn('h-10 rounded-xl', className)}
        data-testid={testId}
      >
        <SelectValue placeholder="None" />
      </SelectTrigger>
      <SelectContent>
        {DOCTOR_SALUTATIONS.map((option) => (
          <SelectItem key={option} value={option}>
            {option}
          </SelectItem>
        ))}
        <SelectItem value={NO_SALUTATION_VALUE}>None</SelectItem>
      </SelectContent>
    </Select>
  );
}
