// Hand-written text for each state page (SEO audit A1): who reports fires there, the official app or site and
// information line, the agency's status words, fire season and ban rules, fire weather districts, and what this map
// adds. Every fact comes from the agencies' own pages as read for the audit's verification pass on 10 November 2026
// (research_notes/Bushfire map SEO audit/verification/australian_facts.md); re-check them before each season (audit C9)
// and move REVIEWED when you do. No penalties, no paraphrased ban rules beyond what is quoted there.
// Paragraphs are HTML: build.mjs inserts them as they are.

export const REVIEWED = '10 November 2026';

export const STATE_TEXT = {
  NSW: [
    'The NSW Rural Fire Service (RFS) reports bush and grass fires across New South Wales and issues their warnings. Its incidents appear in the Hazards Near Me NSW app, which was called Fires Near Me until February 2023, and on this map within minutes of the RFS publishing them. For bush fire information, call the RFS Bush Fire Information Line on 1800 679 737.',
    'The RFS gives every fire a status. <strong>Responding</strong> means firefighters are on their way. <strong>Not Yet Controlled</strong> means the fire is spreading on one or more fronts and containment isn’t in place around its whole edge. <strong>Being Controlled</strong> means containment is in place or planned for the whole perimeter, and <strong>Under Control</strong> means crews are only needed to patrol. Warnings use the three national levels: Advice, Watch and Act, and Emergency Warning.',
    'The statutory Bush Fire Danger Period runs from 1 October to 31 March, although the RFS can vary it locally, and you need a permit to light a fire in the open during it. Fire danger ratings (Moderate, High, Extreme and Catastrophic) are set for each of the state’s 20 fire weather districts, and the RFS Commissioner declares Total Fire Bans for the same districts. This page shows today’s rating and ban for each district.',
    'This map adds what the RFS feed doesn’t put in one place: satellite hotspots from Geoscience Australia, mapped fire perimeters, weather and air quality at each fire, a page for each NSW fire, and fires just across the borders in Queensland, Victoria, South Australia and the ACT.',
  ],
  VIC: [
    'VicEmergency is Victoria’s official source of fire incidents and warnings. It brings together the Country Fire Authority (CFA), Fire Rescue Victoria (FRV) and DEECA, which manages fire on public land. For information, call the VicEmergency Hotline on 1800 226 226 (free call).',
    'VicEmergency describes a fire as <strong>Responding</strong> while crews are on their way, <strong>Not Under Control</strong> while more work is needed to bring it under control, <strong>Contained</strong> once it has stopped spreading but is still burning, <strong>Under Control</strong> once crews have it under control and are making the area safe, and <strong>Safe</strong> when it will be left without further patrols. Planned burns show as In Progress or Patrolled.',
    'CFA declares the Fire Danger Period council by council. It can start as early as October and last until May, and CFA lists the dates for each council. Total Fire Bans are declared for each of Victoria’s 9 fire weather districts, the same districts the fire danger ratings use.',
    'In January 2026 fires across Victoria burnt more than 436,000 hectares and over 1,590 structures, according to CFA. The largest, Berry Lane – Longwood, covered 132,150 hectares.',
    'This map shows VicEmergency incidents and warnings live in your browser, with the time each update was received, alongside satellite hotspots, mapped fire perimeters and fires across the borders in New South Wales and South Australia.',
  ],
  QLD: [
    'Queensland Fire Department (QFD) reports bushfires and grass fires across Queensland and issues their warnings. It also publishes its current bushfire incidents as open data (CC BY 4.0) on data.qld.gov.au, which is what this site’s pages for individual Queensland fires are built from.',
    'QFD’s feed gives each fire a short status, most often <strong>Going</strong>, <strong>Contained</strong> or <strong>Patrolled</strong>. Warnings use the three national levels: Advice, Watch and Act, and Emergency Warning.',
    'Queensland doesn’t use the term Total Fire Ban. Under the Fire Services Act 1990, the commissioner can impose a <strong>local fire ban</strong> on all or part of a council area for up to 14 days, and can declare a state of fire emergency. Fire danger ratings are issued for the state’s 14 fire weather districts.',
    'Besides QFD’s incidents, the map shows fires in national parks and state forests reported by Queensland Parks and Wildlife Service (labelled as an unofficial source), satellite hotspots from Geoscience Australia, and this year’s burnt areas in northern Queensland from NAFI, run by Charles Darwin University.',
  ],
  SA: [
    'The SA Country Fire Service (CFS) reports bushfires and grass fires across South Australia, together with the Metropolitan Fire Service (MFS). The CFS Information Hotline is 1800 362 361.',
    'CFS uses five stages. <strong>Going</strong> is a fire expanding in a certain direction. <strong>Contained</strong> means its spread has stopped, though it may still burn inside the control lines. <strong>Controlled</strong> means the whole perimeter is secured, <strong>Complete</strong> that no further CFS involvement is needed, and <strong>Safe</strong> that no more action or patrols are needed.',
    'The CFS Chief Officer sets Fire Danger Season dates for each of the state’s 15 fire ban districts. For 2026/27 the season began between 15 October and 1 December 2026, depending on the district (1 December for Adelaide Metropolitan, the Mount Lofty Ranges and Kangaroo Island), and ends on 15 or 30 April 2027. Total Fire Bans are declared by fire ban district, the same districts the fire danger ratings use.',
    'This map shows CFS incidents and warnings live in your browser, as the CFS publishes them, with satellite hotspots from Geoscience Australia, mapped fire perimeters and fires across the borders in Victoria, New South Wales and Western Australia.',
  ],
  WA: [
    'The Department of Fire and Emergency Services (DFES) runs Emergency WA, the state’s official website and app for incidents and warnings. The Department of Biodiversity, Conservation and Attractions (DBCA) manages fire in national parks and state forests, including planned burns. For emergency information, call 13 DFES (13 3337).',
    'Western Australia adopted the Australian Warning System’s colours and icons for bushfires in September 2021 and added its action statements on 15 July 2024. WA no longer issues an All Clear: it issues an Advice that the threat is reduced instead. Emergency WA lists incidents as <strong>Monitoring</strong>, <strong>Active</strong>, <strong>Responding</strong> or <strong>On scene</strong>.',
    'DFES declares Total Fire Bans using local government boundaries, usually the day before and after 5 pm. Councils issue Harvest and Vehicle Movement Bans, which can apply outside a Total Fire Ban, and set their own restricted and prohibited burning times. Fire danger ratings cover 49 fire weather districts, more than any other state.',
    'This map shows Emergency WA incidents and warnings and DBCA planned burns live in your browser, with satellite hotspots from Geoscience Australia and this year’s burnt areas in northern WA from NAFI.',
  ],
  TAS: [
    'Tasmania Fire Service (TFS) reports bushfires and vegetation fires across Tasmania, and TasALERT is the state’s official emergency website. The TFS Information Line is 1800 000 699 (free call).',
    'TFS lists fires with short statuses such as <strong>Not Under Control</strong> and <strong>Patrol</strong>. Warnings use the three national levels: Advice, Watch and Act, and Emergency Warning.',
    'Tasmania has no fixed fire season. When the risk rises, TFS declares a Fire Permit Period for a council area, a region or the whole state, and you then need a permit to light a fire in the open. A Total Fire Ban can also be declared for a council area, a region or the whole state, usually for 24 hours. Fire danger ratings are issued for 11 fire weather districts.',
    'TFS content is published for personal, non-commercial use, so this map shows TFS incidents live in your browser rather than copying them onto this page, and it doesn’t show Tasmanian ban status: check TFS for today’s bans. The map adds satellite hotspots from Geoscience Australia and mapped fire perimeters.',
  ],
  NT: [
    'The Northern Territory has no public incident feed that other sites can reuse, so this map shows NT fires as satellite hotspots and burnt areas. For official incidents and warnings, use the PFES Fire Incident Map and SecureNT.',
    'Fire bans in the NT are declared by the Bushfires NT Chief Fire Control Officer and the NT Fire and Rescue Service Chief Fire Officer for fire weather forecast areas. The NT calls them <strong>fire bans</strong>, not Total Fire Bans. A fire danger period can be declared for all or part of the Territory, at different times in the Top End and Central Australia.',
    'The Top End’s bushfire season runs from April to November, and Central Australia’s from October to March. Fire danger ratings are issued for 20 fire weather districts.',
    'Burnt areas come from NAFI (North Australia and Rangelands Fire Information), run by Charles Darwin University, which colours each fire scar by the month it burnt. Hotspots come from Geoscience Australia’s DEA Hotspots, detected by satellites passing several times a day. A hotspot is a heat signature, not a confirmed fire: it can also be a planned burn or another source of heat.',
  ],
  ACT: [
    'The ACT Emergency Services Agency (ESA) reports fires in the Australian Capital Territory and declares Total Fire Bans. For Total Fire Ban information, call Access Canberra on 13 22 81.',
    'ESA’s own incidents carry a resource status (<strong>Resource Allocation Pending</strong>, <strong>Units On Route</strong>, <strong>On Scene</strong> or <strong>Out / Completed</strong>) rather than a fire status. Fires near the border reported by the NSW Rural Fire Service use the RFS words, such as Not Yet Controlled or Under Control.',
    'The ACT bushfire season runs from 1 October to 31 March unless the ESA Commissioner varies it, and the Commissioner can declare a Total Fire Ban for all or part of the ACT. The ACT is a single fire weather district (district 8 in the RFS fire danger feed), so it has one fire danger rating each day, shown on this page.',
    'This map shows ESA incidents live, today’s ACT rating and ban from ESA’s open fire danger feed (CC BY 4.0), satellite hotspots from Geoscience Australia, and fires across the border in New South Wales, which surrounds the territory.',
  ],
};
