import Header from '@/components/Header';
import HeaderMobileView from '@/components/Header-MobileView';
import Navbar from '@/components/Navbar';
import Footer from '@/app/components/Footer/Footer';
import NoticeBoardClient from './NoticeBoardClient';

export const metadata = {
  title: 'Public Notice Board | KUCET',
  description: 'Official public notice board and student attendance summary for Kakatiya University College of Engineering and Technology.',
};

export const dynamic = 'force-dynamic';

export default function NoticeBoardPage() {
  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <Header />
      <HeaderMobileView />
      <Navbar minimalNav={true} brandLabel="NOTICE BOARD" />
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 md:py-10">
        <NoticeBoardClient />
      </main>
      <Footer />
    </div>
  );
}
