import FreezeScreen from '@/components/dashboard/wheeler-reports/FreezeScreen';

/** Tab / section pending — All Dealers style "Loading…" overlay. */
export default function ClientSectionLoading() {
  return (
    <div className="wr-loading-slot" data-wr-loading="1" aria-busy="true">
      <FreezeScreen active />
    </div>
  );
}
