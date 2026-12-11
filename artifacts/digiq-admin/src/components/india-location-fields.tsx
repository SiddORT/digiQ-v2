import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, Plus, Search } from 'lucide-react';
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
  filterAndRankLocationOptions,
  getDefaultCityForIndiaState,
  getIndiaCityOptions,
  getIndiaStateCityFilterOptions,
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
    () => filterAndRankLocationOptions(stateOptions, stateSearch),
    [stateOptions, stateSearch],
  );
  const filteredCities = useMemo(
    () => filterAndRankLocationOptions(cityOptions, citySearch),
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

export interface IndiaStateFilterComboboxProps {
  value: string;
  onChange: (state: string) => void;
  disabled?: boolean;
  className?: string;
  testId?: string;
}

export function IndiaStateFilterCombobox({
  value,
  onChange,
  disabled = false,
  className = 'h-9 w-44 text-xs',
  testId = 'select-filter-state',
}: IndiaStateFilterComboboxProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');

  const stateOptions = useMemo(
    () => getIndiaStateOptions(value === 'all' ? null : value),
    [value],
  );

  const filteredStates = useMemo(
    () => filterAndRankLocationOptions(stateOptions, search),
    [stateOptions, search],
  );

  const normalizedSearch = search.trim().toLowerCase();
  const showAllStatesOption = !normalizedSearch || 'all states'.includes(normalizedSearch);

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (!nextOpen) setSearch('');
  }

  function handleSelect(nextState: string) {
    setOpen(false);
    setSearch('');
    if (nextState === value) {
      return;
    }
    onChange(nextState);
  }

  const displayLabel = value === 'all' ? 'All States' : value;
  const hasAnyMatches = showAllStatesOption || filteredStates.length > 0;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-label="Filter by state"
          disabled={disabled}
          data-testid={testId}
          title="Search and filter by state"
          className={cn(
            'flex items-center justify-between gap-2 whitespace-nowrap rounded-md border border-input bg-transparent px-3 py-2 text-left shadow-sm ring-offset-background focus:outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
            className,
          )}
        >
          <span className="truncate">{displayLabel}</span>
          <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="end">
        <Command shouldFilter={false}>
          <CommandInput
            value={search}
            onValueChange={setSearch}
            placeholder="Search state or UT..."
            className="h-9 text-xs"
            data-testid="input-search-filter-state"
          />
          <CommandList
            className="max-h-60 overscroll-contain touch-pan-y"
            onWheel={(e) => e.stopPropagation()}
            onTouchMove={(e) => e.stopPropagation()}
          >
            {!hasAnyMatches ? (
              <CommandEmpty>No matching state found.</CommandEmpty>
            ) : (
              <>
                {showAllStatesOption && (
                  <CommandGroup>
                    <CommandItem
                      key="__all_states__"
                      value="__all_states__"
                      onSelect={() => handleSelect('all')}
                      className="cursor-pointer text-xs"
                      data-testid="option-filter-state-all"
                    >
                      <Check
                        className={cn(
                          'h-3.5 w-3.5 shrink-0',
                          value === 'all' ? 'opacity-100 text-[#315CEB]' : 'opacity-0',
                        )}
                      />
                      <span className="truncate font-medium">All States</span>
                    </CommandItem>
                  </CommandGroup>
                )}

                {filteredStates.length > 0 && (
                  <CommandGroup>
                    {filteredStates.map((stateName) => {
                      const selected =
                        value !== 'all' && value.toLowerCase() === stateName.toLowerCase();
                      return (
                        <CommandItem
                          key={stateName}
                          value={stateName}
                          onSelect={() => handleSelect(stateName)}
                          className="cursor-pointer text-xs"
                        >
                          <Check
                            className={cn(
                              'h-3.5 w-3.5 shrink-0',
                              selected ? 'opacity-100 text-[#315CEB]' : 'opacity-0',
                            )}
                          />
                          <span className="truncate">{stateName}</span>
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                )}
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export interface IndiaCityFilterComboboxProps {
  state: string;
  value: string;
  onChange: (city: string) => void;
  submittedCities?: readonly string[];
  disabled?: boolean;
  className?: string;
  testId?: string;
}

export function IndiaCityFilterCombobox({
  state,
  value,
  onChange,
  submittedCities,
  disabled = false,
  className = 'h-9 w-44 text-xs',
  testId = 'select-filter-city',
}: IndiaCityFilterComboboxProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');

  const hasState = Boolean(state && state !== 'all');
  const isDisabled = disabled || !hasState;

  useEffect(() => {
    setSearch('');
    if (!hasState) {
      setOpen(false);
    }
  }, [state, hasState]);

  const { standardCities, customCities, allCities } = useMemo(
    () =>
      hasState
        ? getIndiaStateCityFilterOptions(state, submittedCities, value)
        : { standardCities: [], customCities: [], allCities: [] },
    [hasState, state, submittedCities, value],
  );

  const filteredCustomCities = useMemo(
    () => filterAndRankLocationOptions(customCities, search),
    [customCities, search],
  );
  const filteredStandardCities = useMemo(
    () => filterAndRankLocationOptions(standardCities, search),
    [standardCities, search],
  );

  const trimmedSearch = search.trim();
  const normalizedSearch = trimmedSearch.toLowerCase();
  const showAllCitiesOption = !normalizedSearch || 'all cities'.includes(normalizedSearch);

  const canFilterByTypedCity = useMemo(() => {
    if (!trimmedSearch) return false;
    if (normalizedSearch === 'all' || normalizedSearch === 'all cities') return false;
    return !allCities.some((cityName) => cityName.toLowerCase() === normalizedSearch);
  }, [trimmedSearch, normalizedSearch, allCities]);

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (!nextOpen) setSearch('');
  }

  function handleSelect(nextCity: string) {
    setOpen(false);
    setSearch('');
    onChange(nextCity);
  }

  const displayLabel = value === 'all' ? 'All Cities' : value;
  const hasAnyMatches =
    showAllCitiesOption ||
    filteredCustomCities.length > 0 ||
    filteredStandardCities.length > 0 ||
    canFilterByTypedCity;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-label="Filter by city"
          disabled={isDisabled}
          data-testid={testId}
          title={
            !hasState
              ? 'Select a state first to filter by city'
              : 'Search and filter by city'
          }
          className={cn(
            'flex items-center justify-between gap-2 whitespace-nowrap rounded-md border border-input bg-transparent px-3 py-2 text-left shadow-sm ring-offset-background focus:outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
            className,
          )}
        >
          <span className="truncate">{displayLabel}</span>
          <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="end">
        <Command shouldFilter={false}>
          <CommandInput
            value={search}
            onValueChange={setSearch}
            placeholder="Search city or custom town..."
            className="h-9 text-xs"
            data-testid="input-search-filter-city"
          />
          <CommandList
            className="max-h-60 overscroll-contain touch-pan-y"
            onWheel={(e) => e.stopPropagation()}
            onTouchMove={(e) => e.stopPropagation()}
          >
            {!hasAnyMatches ? (
              <CommandEmpty>No matching city found.</CommandEmpty>
            ) : (
              <>
                {showAllCitiesOption && (
                  <CommandGroup>
                    <CommandItem
                      key="__all_cities__"
                      value="__all_cities__"
                      onSelect={() => handleSelect('all')}
                      className="cursor-pointer text-xs"
                      data-testid="option-filter-city-all"
                    >
                      <Check
                        className={cn(
                          'h-3.5 w-3.5 shrink-0',
                          value === 'all' ? 'opacity-100 text-[#315CEB]' : 'opacity-0',
                        )}
                      />
                      <span className="truncate font-medium">All Cities</span>
                    </CommandItem>
                  </CommandGroup>
                )}

                {filteredCustomCities.length > 0 && (
                  <CommandGroup heading="Submitted custom cities">
                    {filteredCustomCities.map((cityName) => {
                      const selected =
                        value !== 'all' && value.toLowerCase() === cityName.toLowerCase();
                      return (
                        <CommandItem
                          key={`custom:${cityName}`}
                          value={cityName}
                          onSelect={() => handleSelect(cityName)}
                          className="cursor-pointer text-xs"
                          data-testid={`option-filter-custom-city-${cityName}`}
                        >
                          <Check
                            className={cn(
                              'h-3.5 w-3.5 shrink-0',
                              selected ? 'opacity-100 text-[#315CEB]' : 'opacity-0',
                            )}
                          />
                          <span className="truncate">{cityName}</span>
                          <span className="ml-auto shrink-0 rounded bg-[#EAF0FE] px-1.5 py-0.5 text-[10px] font-semibold text-[#315CEB]">
                            Custom
                          </span>
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                )}

                {filteredStandardCities.length > 0 && (
                  <CommandGroup heading={filteredCustomCities.length > 0 ? 'Cities & towns' : undefined}>
                    {filteredStandardCities.map((cityName) => {
                      const selected =
                        value !== 'all' && value.toLowerCase() === cityName.toLowerCase();
                      return (
                        <CommandItem
                          key={cityName}
                          value={cityName}
                          onSelect={() => handleSelect(cityName)}
                          className="cursor-pointer text-xs"
                        >
                          <Check
                            className={cn(
                              'h-3.5 w-3.5 shrink-0',
                              selected ? 'opacity-100 text-[#315CEB]' : 'opacity-0',
                            )}
                          />
                          <span className="truncate">{cityName}</span>
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                )}

                {canFilterByTypedCity && (
                  <CommandGroup>
                    <CommandItem
                      key={`typed:${trimmedSearch}`}
                      value={`__custom_filter__:${trimmedSearch}`}
                      onSelect={() => handleSelect(trimmedSearch)}
                      data-testid="option-custom-city-filter"
                      className="cursor-pointer text-xs text-[#315CEB]"
                    >
                      <Search className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">
                        Filter by &ldquo;{trimmedSearch}&rdquo;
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
  );
}
