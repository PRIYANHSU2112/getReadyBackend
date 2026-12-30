import mongoose from 'mongoose';

const uri = 'mongodb+srv://techservlet876_db_user:HzOQzzmvlaajvz8O@cluster0.q5gfuwd.mongodb.net/getready_dev?retryWrites=true&w=majority&appName=Cluster0';

async function run() {
  await mongoose.connect(uri);
  const col = mongoose.connection.collection('membershipplans');

  // Update GLOW_MONTHLY
  await col.updateOne({ planCode: 'GLOW_MONTHLY' }, {
    $set: {
      marketingConfig: {
        badgeText: 'MOST POPULAR',
        heroTitle: 'Get Ready.\nGlow Club.',
        heroSubtitle: 'One membership. Unlimited beauty. Savings that compound every visit.',
        accentColor: '#F59E0B',
        perceivedWorthText: '₹2,400+',
        cartOptInTitle: 'Join Glow Club & Save 15% Today',
        cartOptInSubtitle: 'Get 15% OFF this booking + 500 Welcome Points'
      },
      faqs: [
        { question: 'Can I cancel my membership anytime?', answer: 'Yes. Cancel anytime from your Profile > Membership with zero cancellation fee. Benefits continue till the end of your billing cycle.', displayOrder: 1 },
        { question: 'Is there a lock-in period?', answer: 'No lock-in period. You can subscribe month-to-month and cancel whenever you want with one tap.', displayOrder: 2 },
        { question: 'Do my benefits reset every month?', answer: 'Yes, your 15% discounts, 1.5x points multiplier, and complimentary cleanup refresh on every billing date.', displayOrder: 3 },
        { question: 'How are reward points calculated?', answer: 'Glow Club members earn 1.5 reward points for every ₹1 spent on all salon & spa services.', displayOrder: 4 }
      ]
    }
  });

  // Update GLOW_QUARTERLY
  await col.updateOne({ planCode: 'GLOW_QUARTERLY' }, {
    $set: {
      marketingConfig: {
        badgeText: 'BEST VALUE',
        heroTitle: 'Glow Club 90-Day VIP',
        heroSubtitle: 'Our best value membership with free hygiene kits on every single booking.',
        accentColor: '#10B981',
        perceivedWorthText: '₹6,000+',
        cartOptInTitle: 'Upgrade to 90-Day VIP',
        cartOptInSubtitle: 'Save 20% + 1,200 points + free hygiene kits'
      },
      faqs: [
        { question: 'What is included in the 90-Day VIP?', answer: 'You get 20% flat discount, 2 complimentary cleanups/hair spa, 1,200 welcome bonus points, and free hygiene kits with every visit.', displayOrder: 1 },
        { question: 'Can I share with family?', answer: 'Yes! Family sharing is supported for up to 4 members at your registered address.', displayOrder: 2 }
      ]
    }
  });

  // Update VIP_ANNUAL
  await col.updateOne({ planCode: 'VIP_ANNUAL' }, {
    $set: {
      marketingConfig: {
        badgeText: 'ELITE VIP',
        heroTitle: 'Platinum Luxury Club',
        heroSubtitle: 'The ultimate luxury beauty club for unmatched year-round pampering.',
        accentColor: '#8B5CF6',
        perceivedWorthText: '₹24,000+',
        cartOptInTitle: 'Join Platinum Luxury Club',
        cartOptInSubtitle: 'Save 25% all year + 3,000 points + dedicated concierge'
      },
      faqs: [
        { question: 'What are the annual Platinum perks?', answer: 'You get 25% flat savings on all services for 365 days, 4 complimentary luxury treatments, 3,000 welcome reward points, and a dedicated VIP beauty concierge.', displayOrder: 1 },
        { question: 'Are there any cancellation fees?', answer: 'No cancellation fees ever.', displayOrder: 2 }
      ]
    }
  });

  console.log('Atlas DB plans updated successfully with rich marketingConfig and dynamic FAQs!');
  await mongoose.disconnect();
}

run().catch(console.error);
