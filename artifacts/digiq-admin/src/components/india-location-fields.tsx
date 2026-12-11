import { useMemo, useState } from 'react';
import { Check, ChevronDown, Plus } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { cn } from '@/lib/utils';
import {
  getDefaultCityForIndiaState,
  getIndiaCityOptions,
  getIndiaStateOptions,
} from '@/lib/india-locations';

export interface IndiaLocationFieldsProps {
  state: string;
  city: string;
  onChange: (next: { state: string; city: string }) => void;
  stateId?: string;
  cityId?: string;
  stateTestId?: string;
  cityTestId?: string;
  stateLabel?: string;
  cityLabel?: string;
  required?: boolean;
  disabled?: boolean;
  modal?: boolean;
  allowCustomCity?: boolean;
  gridClassName?: string;
  labelClassName?: string;
  triggerClassName?: string;
}

function filterAndRankOptions(options: readonly string[], rawQuery: string): string[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return options as string[];

  const prefixMatches: string[] = [];
  const substringMatches: string[] = [];
  for (const option of options) {
    const lower = option.toLowerCase();
    if (lower.startsWith(query)) {
      prefixMatches.push(option);
    } else if (lower.includes(query)) {
      substringMatches.push(option);
    }
  }
  return [...prefixMatches, ...substringMatches];
}

export function IndiaLocationFields({
  state,
  city,
  onChange,
  stateId = 'india-state',
  cityId = 'india-city',
  stateTestId,
  cityTestId,
  stateLabel = 'State',
  cityLabel = 'City',
  required = false,
  disabled = false,
  modal = false,
  allowCustomCity = true,
  gridClassName = 'grid gap-3.5 sm:grid-cols-2',
  labelClassName = 'text-xs font-semibold text-[#172B4D]',
  triggerClassName = 'h-10 rounded-xl border-[#D5E1F3] bg-white',
}: IndiaLocationFieldsProps) {
  const [stateOpen, setStateOpen] = useState(false);
  const [cityOpen, setCityOpen] = useState(false);
  const [stateSearch, setStateSearch] = useState('');
  const [citySearch, setCitySearch] = useState('');

  const stateOptions = useMemo(() => getIndiaStateOptions(state), [state]);
  const cityOptions = useMemo(() => getIndiaCityOptions(state, city), [state, city]);

  const filteredStates = useMemo(
    () => filterAndRankOptions(stateOptions, stateSearch),
    [stateOptions, stateSearch],
  );
  const filteredCities = useMemo(
    () => filterAndRankOptions(cityOptions, citySearch),
    [cityOptions, citySearch],
  );

  const trimmedCitySearch = citySearch.trim();
  const canUseCustomCity = useMemo(() => {
    if (!allowCustomCity || !trimmedCitySearch) return false;
    const lower = trimmedCitySearch.toLowerCase();
    return !cityOptions.some((option) => option.toLowerCase() === lower);
  }, [allowCustomCity, trimmedCitySearch, cityOptions]);

  function handleStateOpenChange(open: boolean) {
    setStateOpen(open);
    if (!open) setStateSearch('');
  }

  function handleCityOpenChange(open: boolean) {
    setCityOpen(open);
    if (!open) setCitySearch('');
  }

  function handleSelectState(nextState: string) {
    setStateOpen(false);
    setStateSearch('');
    setCitySearch('');
    if (nextState === state) {
      return;
    }
    onChange({
      state: nextState,
      city: getDefaultCityForIndiaState(nextState),
    });
  }

  function handleSelectCity(nextCity: string) {
    const cleaned = nextCity.trim();
    if (!cleaned) return;
    setCityOpen(false);
    setCitySearch('');
    onChange({
      state,
      city: cleaned,
    });
  }

  return (
    <div className={gridClassName}>
      <div className="space-y-1.5">
        <Label htmlFor={stateId} className={labelClassName}>
          {stateLabel} {required && <span className="text-red-500">*</span>}
        </Label>
        <Popover open={stateOpen} onOpenChange={handleStateOpenChange} modal={modal}>
          <PopoverTrigger asChild>
            <button
              id={stateId}
              type="button"
              role="combobox"
              aria-expanded={stateOpen}
              disabled={disabled}
              data-testid={stateTestId}
              className={cn(
                'flex w-full items-center justify-between gap-2 border border-input px-3 py-2 text-left text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
                triggerClassName,
              )}
            >
              <span className={cn('truncate', state ? 'text-[#172B4D]' : 'text-muted-foreground')}>
                {state || 'Select state'}
              </span>
              <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
            <Command shouldFilter={false}>
              <CommandInput
                value={stateSearch}
                onValueChange={setStateSearch}
                placeholder="Search state or UT..."
              />
              <CommandList
                className="max-h-60 overscroll-contain touch-pan-y"
                onWheel={(e) => e.stopPropagation()}
                onTouchMove={(e) => e.stopPropagation()}
              >
                {filteredStates.length === 0 ? (
                  <CommandEmpty>No state found.</CommandEmpty>
                ) : (
                  <CommandGroup>
                    {filteredStates.map((stateName) => (
                      <CommandItem
                        key={stateName}
                        value={stateName}
                        onSelect={() => handleSelectState(stateName)}
                        className="cursor-pointer"
                      >
                        <Check
                          className={cn(
                            'h-3.5 w-3.5 shrink-0',
                            state === stateName ? 'opacity-100 text-[#315CEB]' : 'opacity-0',
                          )}
                        />
                        <span className="truncate">{stateName}</span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                )}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={cityId} className={labelClassName}>
          {cityLabel} {required && <span className="text-red-500">*</span>}
        </Label>
        <Popover open={cityOpen} onOpenChange={handleCityOpenChange} modal={modal}>
          <PopoverTrigger asChild>
            <button
              id={cityId}
              type="button"
              role="combobox"
              aria-expanded={cityOpen}
              disabled={disabled || (!allowCustomCity && cityOptions.length === 0) || !state.trim()}
              data-testid={cityTestId}
              className={cn(
                'flex w-full items-center justify-between gap-2 border border-input px-3 py-2 text-left text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
                triggerClassName,
              )}
            >
              <span className={cn('truncate', city ? 'text-[#172B4D]' : 'text-muted-foreground')}>
                {city || 'Select city'}
              </span>
              <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
            <Command shouldFilter={false}>
              <CommandInput
                value={citySearch}
                onValueChange={setCitySearch}
                placeholder={
                  allowCustomCity ? 'Search or type city / town...' : 'Search city...'
                }
              />
              <CommandList
                className="max-h-60 overscroll-contain touch-pan-y"
                onWheel={(e) => e.stopPropagation()}
                onTouchMove={(e) => e.stopPropagation()}
              >
                {filteredCities.length === 0 && !canUseCustomCity ? (
                  <CommandEmpty>No city found.</CommandEmpty>
                ) : (
                  <>
                    {filteredCities.length > 0 && (
                      <CommandGroup>
                        {filteredCities.map((cityName) => (
                          <CommandItem
                            key={cityName}
                            value={cityName}
                            onSelect={() => handleSelectCity(cityName)}
                            className="cursor-pointer"
                          >
                            <Check
                              className={cn(
                                'h-3.5 w-3.5 shrink-0',
                                city === cityName ? 'opacity-100 text-[#315CEB]' : 'opacity-0',
                              )}
                            />
                            <span className="truncate">{cityName}</span>
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    )}
                    {canUseCustomCity && (
                      <CommandGroup>
                        <CommandItem
                          key={`custom-city-${trimmedCitySearch}`}
                          value={`__custom__:${trimmedCitySearch}`}
                          onSelect={() => handleSelectCity(trimmedCitySearch)}
                          data-testid="option-custom-city"
                          className="cursor-pointer text-[#315CEB]"
                        >
                          <Plus className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate">
                            Use &ldquo;{trimmedCitySearch}&rdquo;
                          </span>
                        </CommandItem>
                      </CommandGroup>
                    )}
                  </>
                )}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}
