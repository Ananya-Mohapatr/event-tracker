// Event templates: each activity = [name, category, suggested % of budget, [default tasks], [required items]]
export const CATEGORIES = [
  'Venue', 'Food and Catering', 'Decoration', 'Transportation', 'Clothing',
  'Photography', 'Entertainment', 'Accommodation', 'Invitations', 'Miscellaneous',
];

const A = (name, category, pct, tasks = [], items = []) => ({ name, category, pct, tasks, items });

export const TEMPLATES = {
  wedding: [
    A('Venue Booking', 'Venue', 15, ['Shortlist venues', 'Pay booking advance', 'Finalise layout']),
    A('Catering', 'Food and Catering', 25, ['Menu tasting', 'Finalise menu', 'Confirm headcount'], [['Plates', 300], ['Glasses', 300], ['Tables', 40], ['Chairs', 300], ['Water Bottles', 300], ['Serving Staff', 25]]),
    A('Photography', 'Photography', 6, ['Book photographer', 'Share shot list']),
    A('Videography', 'Photography', 4, ['Book videographer', 'Plan highlight reel']),
    A('Decoration', 'Decoration', 10, ['Finalise theme', 'Approve mood board'], [['Flowers', 1], ['Stage backdrop', 1], ['Lighting', 1]]),
    A('Makeup', 'Miscellaneous', 3, ['Book makeup artist', 'Trial session']),
    A('Bridal Outfit', 'Clothing', 6, ['Select outfit', 'Fittings']),
    A('Groom Outfit', 'Clothing', 3, ['Select outfit', 'Fittings']),
    A('Jewellery', 'Miscellaneous', 5, ['Finalise jewellery list', 'Collect jewellery']),
    A('Invitations', 'Invitations', 2, ['Design invitation', 'Print invitations', 'Send invitations']),
    A('Transportation', 'Transportation', 4, ['Book guest transport', 'Arrange baraat vehicles']),
    A('Accommodation', 'Accommodation', 5, ['Block hotel rooms', 'Prepare room allocation']),
    A('Entertainment', 'Entertainment', 4, ['Book DJ / band', 'Plan sangeet performances']),
    A('Ritual Arrangements', 'Miscellaneous', 3, ['Confirm priest', 'Collect ritual items']),
    A('Miscellaneous Expenses', 'Miscellaneous', 5),
  ],
  engagement: [
    A('Venue', 'Venue', 25, ['Book venue']), A('Catering', 'Food and Catering', 30, ['Finalise menu']),
    A('Decoration', 'Decoration', 12), A('Photography', 'Photography', 8, ['Book photographer']),
    A('Outfits', 'Clothing', 10), A('Rings & Jewellery', 'Miscellaneous', 5), A('Invitations', 'Invitations', 3),
    A('Entertainment', 'Entertainment', 4), A('Miscellaneous Expenses', 'Miscellaneous', 3),
  ],
  birthday: [
    A('Venue', 'Venue', 25, ['Book venue']), A('Food and Cake', 'Food and Catering', 35, ['Order cake', 'Finalise menu']),
    A('Decoration', 'Decoration', 15, ['Order balloons & banners']), A('Entertainment', 'Entertainment', 12, ['Book entertainer']),
    A('Return Gifts', 'Miscellaneous', 6), A('Invitations', 'Invitations', 3), A('Photography', 'Photography', 4),
  ],
  anniversary: [
    A('Venue', 'Venue', 25), A('Catering', 'Food and Catering', 35), A('Decoration', 'Decoration', 12),
    A('Photography', 'Photography', 8), A('Entertainment', 'Entertainment', 10), A('Gifts', 'Miscellaneous', 6),
    A('Invitations', 'Invitations', 4),
  ],
  corporate: [
    A('Venue', 'Venue', 25, ['Book venue', 'Check AV set-up']), A('Catering', 'Food and Catering', 25, ['Finalise menu']),
    A('Audio Visual & Tech', 'Miscellaneous', 12, ['Test AV equipment']), A('Marketing & Branding', 'Decoration', 10, ['Print banners', 'Prepare giveaways']),
    A('Speakers & Entertainment', 'Entertainment', 10), A('Transportation', 'Transportation', 5),
    A('Accommodation', 'Accommodation', 5), A('Registration & Invitations', 'Invitations', 3), A('Miscellaneous Expenses', 'Miscellaneous', 5),
  ],
  conference: [
    A('Venue & Halls', 'Venue', 28, ['Book venue', 'Confirm hall layouts']), A('Catering', 'Food and Catering', 22),
    A('Speakers & Honoraria', 'Entertainment', 15, ['Confirm speakers']), A('Audio Visual & Streaming', 'Miscellaneous', 10),
    A('Registration & Badges', 'Invitations', 4), A('Marketing & Promotion', 'Miscellaneous', 8), A('Accommodation', 'Accommodation', 6),
    A('Transportation', 'Transportation', 4), A('Miscellaneous Expenses', 'Miscellaneous', 3),
  ],
  seminar: [
    A('Venue', 'Venue', 30), A('Catering', 'Food and Catering', 25), A('Speakers', 'Entertainment', 18),
    A('Audio Visual', 'Miscellaneous', 10), A('Materials & Printing', 'Invitations', 7), A('Promotion', 'Miscellaneous', 6), A('Miscellaneous Expenses', 'Miscellaneous', 4),
  ],
  festival: [
    A('Venue & Permissions', 'Venue', 18, ['Obtain permits']), A('Food Stalls & Catering', 'Food and Catering', 22),
    A('Decoration & Lighting', 'Decoration', 18), A('Entertainment & Artists', 'Entertainment', 20),
    A('Security & Safety', 'Miscellaneous', 8), A('Transportation', 'Transportation', 5), A('Promotion', 'Invitations', 5), A('Miscellaneous Expenses', 'Miscellaneous', 4),
  ],
  family: [
    A('Venue', 'Venue', 25), A('Catering', 'Food and Catering', 38), A('Decoration', 'Decoration', 10),
    A('Photography', 'Photography', 6), A('Transportation', 'Transportation', 8), A('Gifts', 'Miscellaneous', 8), A('Miscellaneous Expenses', 'Miscellaneous', 5),
  ],
  religious: [
    A('Venue / Temple Arrangements', 'Venue', 20), A('Ritual Materials', 'Miscellaneous', 20, ['Collect puja items']),
    A('Priest & Honorarium', 'Miscellaneous', 10), A('Prasad & Catering', 'Food and Catering', 28),
    A('Decoration', 'Decoration', 10), A('Transportation', 'Transportation', 5), A('Miscellaneous Expenses', 'Miscellaneous', 7),
  ],
  travel: [
    A('Transportation', 'Transportation', 30, ['Book tickets']), A('Accommodation', 'Accommodation', 30, ['Book stays']),
    A('Food', 'Food and Catering', 15), A('Activities & Sightseeing', 'Entertainment', 12, ['Book tours']),
    A('Travel Insurance & Visas', 'Miscellaneous', 5), A('Shopping & Souvenirs', 'Miscellaneous', 3), A('Contingency', 'Miscellaneous', 5),
  ],
  custom: [
    A('Venue', 'Venue', 30), A('Food and Catering', 'Food and Catering', 30), A('Decoration', 'Decoration', 15),
    A('Transportation', 'Transportation', 10), A('Miscellaneous Expenses', 'Miscellaneous', 15),
  ],
};

export const EVENT_TYPES = Object.keys(TEMPLATES);

export function templateFor(type) {
  return TEMPLATES[type] || TEMPLATES.custom;
}
