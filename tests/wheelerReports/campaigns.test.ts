import { describe, expect, it } from 'vitest';
import { channelFor, googleGroupFor, locationFromCampaignName, storeForCampaign } from '@/lib/wheelerReports/campaigns';
import { AL_STORES, storeId } from './helpers';

describe('campaign naming', () => {
  it.each([
    ['WA | Search | Manufacturer_Brinkley | TN Jackson', 'Search', 'Search | Manufacturer | TN Jackson', 'Jackson, TN'],
    ['WA | Search | RV_Dealer | TN Johnson City', 'Search', 'Search | RV_Dealer | TN Johnson City', 'Johnson City, TN'],
    ['WA | Search | Type_New_All | NC Greenville', 'Search', 'Search | Type_New_All | NC Greenville', 'Greenville / Chocowinity, NC'],
    ['WA | Search | Brand | Lake Park, FL', 'Search', 'Search | Brand', 'Lake Park, GA'],
    ['WA | PMAX | Generic | NC Greenville', 'Performance Max', 'PMax | Generic | NC Greenville', 'Greenville / Chocowinity, NC'],
    ['WA | PMAX | All Locations | Get Direction Goal', 'Performance Max', 'PMax | Get Directions', null],
    ['WA | VLA | VA Richmond', 'Performance Max', 'VLA | VA Richmond', 'Richmond, VA'],
    ['WA | VLA | API FEED | September 2026 | Johnson city', 'Performance Max', 'VLA', 'Johnson City, TN'],
    ['WA | Display | All Locations (Except LP) | Insider Pricing Event', 'Display', 'Display', null],
    ['WA | Display | State VA | RV Closeout | November 2026', 'Display', 'Display', 'Richmond, VA'],
    ['WA | Display | State TN | RV Closeout | November 2026', 'Display', 'Display', null],
  ])('%s', (name, channel, group, store) => {
    const ch = channelFor(name);
    expect(ch).toBe(channel);
    expect(googleGroupFor(name, ch)).toBe(group);
    expect(storeForCampaign(name, AL_STORES)).toBe(store ? storeId(store) : null);
  });

  it('extracts XX City location tokens', () => {
    expect(locationFromCampaignName('WA | Search | RV_Dealer | TN Jackson')).toBe('TN Jackson');
    expect(locationFromCampaignName('WA | Display | All Locations | Event')).toBeNull();
  });

  it('prefers the API channel', () => expect(channelFor('Anything', 'PERFORMANCE_MAX')).toBe('Performance Max'));
});
