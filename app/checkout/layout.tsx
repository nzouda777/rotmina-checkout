import { MetaPixel } from '@/components/meta/meta-pixel'

// Every checkout page (checkout, success, error) gets the Meta Pixel. It is
// mounted once here, so client-side navigations between these pages keep the
// same Pixel instance and only add a PageView.
export default function CheckoutLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <>
      {children}
      <MetaPixel />
    </>
  )
}
