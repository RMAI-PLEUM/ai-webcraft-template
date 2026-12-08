/** The current production build remains manual until LMS Next is separately promoted. */
export function shouldAutoCompleteOnEnded(input: {
  nextEnabled: boolean;
  previewMode: boolean;
  status: string | null | undefined;
  type: 'ended' | 'pause' | 'play' | 'source-refreshed' | 'time';
}): boolean {
  return (
    input.nextEnabled &&
    !input.previewMode &&
    input.type === 'ended' &&
    input.status !== 'COMPLETED'
  );
}
