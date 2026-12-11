import { dayCountInclusive } from '@/lib/ga4/dateRange';

/**
 * GA4 daily summary pilot — dealers whose overview / channel breakdown are read
 * from smart_sum_* tables instead of scanning smart_ga4_page_data.
 * Dealers not listed here never touch the summary path.
 */

export const GA4_SUMMARY_PILOT_CLIENT_IDS = new Set([
  '2728830488', // A&L RV Sales
  '1162028739', // Gerzeny's RV
  '6999622645', // Chesaco RV
  '5691491478', // Zoomers RV
  '4668711550', // Trailer Source Inc
  '6250904299', // United Motorsports & RV
  '9842851162', // Sky River RV
  '9080903239', // Southland RV
  '8841710958', // Johnston RV
  '260260849', // Toppers RV
  '5281027171', // FIFE RV Center
  '2562396503', // Ricks RV
  '3759117472', // Clearcreek RVs TX
  '2721177227', // Peak Honda World
  '2360685226', // Coastal RV
  '5152307309', // Happy Camper RV
  '5592824688', // Pierce RV Great Falls
  '8749374349', // 4Zs RVs (Interact)
  '3894496296', // Airstream of Arkansas (Interact)
  '8881717635', // Bama rv (Interact)
  '5364794945', // Bill Thomas Campers (Interact)
  '4549269035', // CampInc (Interact)
  // Chesaco RV 6999622645 already listed above
  '5755644291', // Maxie Price RV (Interact)
  '6460838510', // Midway RV Center (Interact)
  '488499138', // Moix Rv (Interact)
  '8441648962', // Owensboro RV (Interact)
  '5836514870', // Royal RV Center (Interact)
  '9306581564', // RV Connection Inc (Interact)
  '4748993588', // RV Dynasty (Interact)
  '5978801601', // The RV Store of Utah (Interact)
  '8182570850', // Camp-A-Rama-1
  // Southland RV 9080903239 already listed above
  '8824163456', // Airstream of Georgia (Scout)
  '1275929107', // Discover RV (Scout)
  '3564927200', // United RV Inc (Scout)
  '8342406219', // Youngblood RV (Scout)
  '2584163609', // Brinson Powersports of Athens (Dealer Spike)
  '8383799654', // Brinson Powersports of Corsicana (Dealer Spike)
  '1421445735', // Destination Cycle (Dealer Spike)
  '3264886766', // Epic Cottonwood (Dealer Spike)
  '2513593398', // Epic Powersports Gilla Valley (Dealer Spike)
  '5913501491', // Epic Show Low (Dealer Spike)
  '2473787405', // Honda HFX (Dealer Spike)
  '4662386311', // Jay's of Mauston (Dealer Spike)
  '7543766464', // Jay's Power Center Update (Dealer Spike)
  '9771759813', // Kendallville Powersports (Dealer Spike)
  '8155900509', // Souheganvalley Motorsports (Dealer Spike)
  '5458560480', // United Motorsports of Belfry (Dealer Spike)
  '3335577278', // United Motorsports of Cincinnati (Dealer Spike)
  '3393059792', // United Motorsports of Danville (Dealer Spike)
  '2396719901', // United Motorsports of Fairfield (Dealer Spike)
  '5232980684', // United Motorsports of Lexington (Dealer Spike)
  '5855948560', // United Motorsports of Logan (Dealer Spike)
  '6206132000', // United Motorsports of Middlesboro (Dealer Spike)
  '5225311962', // United Motorsports of Richmond (Dealer Spike)
  '7231326744', // XGRiD Campers (Master) (Dealer Spike)
  '7979377615', // BC - McKibben Boating Center (blank CMS)
  '3454932870', // Fort Kent Powersports (blank CMS)
  '4847086431', // Honda Fairfield (blank CMS)
  '9713006747', // LW - McKibben Powersports Lake Wales (blank CMS)
  '5712913774', // Redline Powersports Augusta (blank CMS)
  '4568026047', // Redline Powersports Commonwealth (blank CMS)
  '7084352568', // Redline Powersports Myrtle Beach (blank CMS)
  '2505143058', // Redline Powersports Sumter (blank CMS)
  '7725571478', // SB - McKibben Powersports Sebring (blank CMS)
  '7216129807', // Navigant HD - Davidson of Waco (Made by Motive)
  '3292237794', // Navigant HD - Lucky Penny Cycle (Made by Motive)
  '8944768193', // Navigant HD - Lumberjack Harley Davidson (Made by Motive)
  '8437525652', // Navigant HD - Texarkana Harley Davidson (Made by Motive)
  '4369029458', // Navigant HD - Texas Harley Davidson (Made by Motive)
  '4510529843', // Navigant HD - Texoma Harley Davidson (Made by Motive)
  '9839025427', // Navigant HD - Rough Neck Harley Davidson (Made by Motive)
  '3403433847', // Tallahassee Harley-Davidson (Made by Motive)
  '3244269598', // BP Greenville (DX1)
  '5100919895', // BP Longview (DX1)
  '3787010900', // BP Tyler (DX1)
  '7928680699', // Hobbytime Boliver (DX1)
  '8846906688', // Hobbytime Clinton (DX1)
  '1037529590', // Scranton Powersports (DX1)
  '7293893546', // Beaver Coach Sales (CMS Unknown)
  '6478055275', // Flip My Cycle (CMS Unknown)
  '7060581857', // Link Ford RL (CMS Unknown)
  '5950314334', // Link RVs Minong (CMS Unknown)
  '4174607404', // Kokomo Honda (Dealer.com)
  '4174607403', // Kokomo Toyota (Dealer.com)
  '3166555059', // Link Chrysler Dodge Jeep Ram - Rice Lake (Dealer.com)
  '7666054496', // Link Ford Minong (Dealer.com)
  '2072369251', // Johnson Bros Lincoln (DealerOn)
  '3625691103', // Southwest Ford (DealerOn)
  '1992343311', // SouthWest Nissan (DealerOn)
  '9052006098', // SouthWest Volkswagen (DealerOn)
  '4311838303', // Tipton Motorsports (Overfuel)
  '7816421446', // Millers RV (RideDigital)
  '9153783749', // Gainesville Harley-Davidson (Room 58)
  '2961835070', // Republic Powersports Austin (ScoutX)
  '5407023162', // Republic Powersports Braunfels (ScoutX)
  '8097135390', // Republic Powersports Selam (ScoutX)
]);

/** Days not yet summarised (live / re-synced) are read raw; above this, use the old path. */
const MAX_UNCOVERED_DAYS = 7;

export function isGa4SummaryPilot(clientId) {
  return GA4_SUMMARY_PILOT_CLIENT_IDS.has(String(clientId || '').trim());
}

export async function canUseGa4Summary(supabase, clientId, from, to) {
  if (!isGa4SummaryPilot(clientId)) return false;
  const { data, error } = await supabase.rpc('get_ga4_summary_coverage', {
    p_client_id: String(clientId).trim(),
    p_from: from,
    p_to: to,
  });
  if (error || !data?.enabled) return false;
  return Number(data.uncovered_days) <= MAX_UNCOVERED_DAYS;
}

/** Per-page VDP summary rows cover the range (channel / inventory filters can skip raw GA4). */
export async function canUseGa4VdpPaths(supabase, clientId, from, to) {
  if (!isGa4SummaryPilot(clientId)) return false;
  const { data, error } = await supabase.rpc('ga4_vdp_path_usable', {
    p_client_id: String(clientId).trim(),
    p_from: from,
    p_to: to,
  });
  return !error && data === true;
}

export function singleCallPlan(from, to) {
  return { chunkDays: Math.max(dayCountInclusive(from, to), 1), concurrency: 1 };
}

/**
 * Inventory breakdowns for pilot dealers run as one call: their VDP total comes from
 * the summary, and channel filters read the per-page summary rows when they cover the range.
 */
export async function pilotBreakdownChunkPlan(supabase, clientId, from, to, plan, channels) {
  if (!isGa4SummaryPilot(clientId)) return plan;
  if (!channels?.length) return singleCallPlan(from, to);
  return (await canUseGa4VdpPaths(supabase, clientId, from, to)) ? singleCallPlan(from, to) : plan;
}

export function inventoryFiltersActive(inv = {}) {
  return Boolean(
    inv.p_years?.length ||
      inv.p_makes?.length ||
      inv.p_models?.length ||
      inv.p_types?.length ||
      inv.p_locations?.length ||
      (inv.p_condition && inv.p_condition !== 'BOTH')
  );
}
