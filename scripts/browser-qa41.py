"""Full browser QA for XERVALI 4.1. Local writes use a disposable DB.
--live read-only production smoke suite; does not create orders/accounts, upload or change settings.
"""
import argparse, os, re, socket, subprocess, tempfile, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
ROOT=Path(__file__).resolve().parents[1]
PASSWORD='Browser-QA-Only-2026!'
SIZES=[(1440,900),(768,1024),(390,844),(360,800)]
def heading(page, pattern, timeout=30000):
    expect(page.get_by_role('heading', name=re.compile(pattern,re.I)).first).to_be_visible(timeout=timeout)
def visit(page, base, route, pattern):
    page.goto(base.rstrip('/')+'/#'+route,wait_until='domcontentloaded')
    heading(page,pattern)
    expect(page.locator('main')).to_be_visible()
    expect(page.get_by_role('heading',name='Unable to load this page')).to_have_count(0)
def width(page):
    viewport=page.viewport_size['width']
    actual=page.evaluate('document.documentElement.scrollWidth')
    assert actual<=viewport+2, f'Horizontal overflow {actual} > {viewport} at {page.url}'
def setsize(page,size):
    page.set_viewport_size({'width':size[0],'height':size[1]})
def screenshot(page, label):
    folder=ROOT/'test-artifacts';folder.mkdir(exist_ok=True)
    page.screenshot(path=folder/(label+'.png'),full_page=True,animations='disabled')
def check_receipt(browser):
    html=subprocess.check_output(['node','-e',"""const {message}=require('./client/api_server/order-email');const o={orderNumber:'XV-DEMO',createdAt:'2027-01-01',user:{name:'Customer Example',email:'buyer@example.test'},status:'Processing',paymentMethod:'Cash on delivery',paymentCurrency:'PKR',paymentAmount:3300,paymentBreakdown:{itemsPrice:2800,shippingPrice:500,discountAmount:0,taxPrice:0},orderItems:[{name:'Travel accessory',qty:1}]};process.stdout.write(message({origin:'https://store.example.test'},o,'customer').html);"""],cwd=ROOT,text=True)
    context=browser.new_context()
    page=context.new_page()
    for size in SIZES:
        setsize(page,size);page.set_content(html)
        heading(page,'Thank you for your order')
        expect(page.get_by_text('XV-DEMO',exact=True)).to_be_visible()
        expect(page.get_by_text(re.compile(r'^PKR\s*3,300\.00$'))).to_be_visible()
        expect(page.get_by_role('link',name='View your order')).to_have_attribute('href','https://store.example.test/#orders')
        width(page)
        screenshot(page,'receipt-'+str(size[0]))
    context.close()
def check_guest(page,base,live=False):
    cfg=page.request.get(base+'/api/config').json()
    products=page.request.get(base+'/api/products').json()
    settings=page.request.get(base+'/api/settings').json()
    whatsapp_number=re.sub(r'[\s()-]','',str(settings.get('whatsapp') or '')).lstrip('+')
    if re.fullmatch(r'03\d{9}',whatsapp_number):
        whatsapp_number='92'+whatsapp_number[1:]
    has_whatsapp=settings.get('whatsappEnabled',True) and bool(re.fullmatch(r'[1-9]\d{7,14}',whatsapp_number))
    assert products, 'No catalogue products available'
    for size in SIZES:
        setsize(page,size)
        visit(page,base,'login','Welcome back')
        expect(page.locator('.auth-shell')).to_be_visible()
        page.locator('input[name=password]').fill('Testing-Visibility-Only')
        page.get_by_role('button',name='Show password',exact=True).click()
        expect(page.locator('input[name=password]')).to_have_attribute('type','text')
        page.get_by_role('button',name='Hide password',exact=True).click()
        expect(page.locator('input[name=password]')).to_have_attribute('type','password')
        page.locator('input[name=password]').fill('')
        if live and cfg.get('googleClientId'):
            expect(page.locator('#google-signin iframe')).to_be_visible(timeout=30000)
        width(page);screenshot(page,('live' if live else 'local')+'-login-'+str(size[0]))
        page.locator('.account-menu summary').click()
        expect(page.locator('.account-popover')).to_be_visible()
        for label in ['Sign in','Create account','Your orders','Wishlist','Forgot password?']:
            expect(page.locator('.account-popover').get_by_role('link',name=label,exact=True)).to_be_visible()
        width(page)
        page.keyboard.press('Escape')
        expect(page.locator('.account-popover')).not_to_be_visible()
        visit(page,base,'account','Your account');width(page)
        visit(page,base,'register','Create an account')
        expect(page.locator('input[name=confirmPassword]')).to_be_visible();width(page)
        visit(page,base,'forgot','Forgot your password')
        if cfg.get('passwordRecovery'):
            expect(page.get_by_role('button',name='Send recovery code')).to_be_visible()
        else:
            expect(page.get_by_text('Email recovery is temporarily unavailable.')).to_be_visible()
        width(page)
        visit(page,base,'reset/invalid','Reset link is invalid');width(page)
        visit(page,base,'home','.+');width(page)
        cart=page.locator('.floating-cart');expect(cart).to_be_visible()
        whatsapp=page.locator('.floating-whatsapp')
        if has_whatsapp:
            expect(whatsapp).to_be_visible()
            assert whatsapp.get_attribute('href').startswith('https://wa.me/'+whatsapp_number+'?text=')
            w=whatsapp.bounding_box();c=cart.bounding_box()
            assert w and c and w['x']+w['width']<c['x'], 'Floating buttons overlap'
        else:
            expect(whatsapp).to_have_count(0)
        page.evaluate('window.scrollTo(0, document.body.scrollHeight)')
        box=cart.bounding_box();assert box and box['y']>=0 and box['x']+box['width']<=size[0]+1 and box['y']+box['height']<=size[1]+1
        page.evaluate('window.scrollTo(0, 0)')
        # Product and shop state may be merchant-customized, so don't hardcode titles on production.
        visit(page,base,'shop','The collection');width(page)
        expect(page.locator('.product-card').first).to_be_visible()
        page.locator('.product-card').first.get_by_role('button',name='Quick view').click()
        dialog=page.get_by_role('dialog',name='Product preview')
        expect(dialog).to_be_visible()
        box=dialog.bounding_box()
        assert box and box['x']>=-1 and box['y']>=-1 and box['x']+box['width']<=size[0]+1 and box['y']+box['height']<=size[1]+1, f'Preview outside viewport: {box}'
        dialog.get_by_role('button',name='Close').click()
        expect(dialog).not_to_be_visible()
        p=products[0];visit(page,base,'product/'+p['_id'],re.escape(p['name']));width(page)
        visit(page,base,'guide','Find your match|Shopping guide|Find your');width(page)
        visit(page,base,'admin','Please sign in');width(page)
    print('Guest routes, account menu, passwords, recovery, Google button (if configured), desktop/tablet/mobile: passed',flush=True)
def check_local(page,base,browser):
    setsize(page,SIZES[0]);visit(page,base,'register','Create an account')
    form=page.locator('[data-form=register]')
    for n,v in [('name','Browser QA Customer'),('email','browser-customer@example.test'),('password',PASSWORD),('confirmPassword','Mismatch-Only-Password!')]:
        form.locator('[name='+n+']').fill(v)
    form.get_by_role('button',name='Create account',exact=True).click()
    expect(form.get_by_role('alert')).to_contain_text('Passwords do not match')
    form.locator('[name=confirmPassword]').fill(PASSWORD);form.get_by_role('button',name='Create account',exact=True).click();expect(page.locator('.store-home')).to_be_visible()
    expect(page.locator('#toast')).to_contain_text('Account created successfully')
    page.locator('.account-menu summary').click();page.locator('.account-popover').get_by_role('button',name='Sign out').click();expect(page.locator('#toast')).to_have_text('Signed out.')
    for size in [SIZES[0],SIZES[2],SIZES[3]]:
        setsize(page,size);visit(page,base,'login','Welcome back')
        page.locator('[name=email]').fill('browser-customer@example.test')
        page.locator('[name=password]').fill(PASSWORD)
        page.locator('[data-form=login]').get_by_role('button',name='Sign in',exact=True).click()
        expect(page.locator('.store-home')).to_be_visible();expect(page.locator('#toast')).to_have_text('Successfully logged in!')
        expect(page.locator('.account-cards')).to_have_count(0)
        cart=page.locator('.floating-cart');expect(cart).to_be_visible();expect(cart.locator('.cart-count')).to_have_text('0')
        page.evaluate('window.scrollTo(0, document.body.scrollHeight)')
        box=cart.bounding_box();toast=page.locator('#toast').bounding_box()
        assert box and box['y']>=0 and box['x']+box['width']<=size[0] and box['y']+box['height']<=size[1]
        assert toast and toast['y']+toast['height']<=box['y'], 'Toast overlaps cart'
        cart.click();heading(page,'Your shopping bag|Your bag');width(page)
        page.locator('.account-menu summary').click();page.locator('.account-popover').get_by_role('button',name='Sign out').click();expect(page.locator('#toast')).to_have_text('Signed out.')
    visit(page,base,'login','Welcome back')
    page.locator('[name=email]').fill('browser-customer@example.test');page.locator('[name=password]').fill(PASSWORD)
    page.locator('[data-form=login]').get_by_role('button',name='Sign in',exact=True).click();expect(page.locator('.store-home')).to_be_visible()
    page.locator('.account-menu summary').click();page.locator('.account-popover').get_by_role('link',name='Account overview').click();heading(page,'Hello, Browser')
    expect(page.locator('.account-cards')).to_be_visible()
    for route,label in [('orders','Your orders'),('wishlist','Your wishlist'),('concierge','Personal concierge'),('security','Account security'),('support','Support tickets'),('tools','My shopping tools')]:
        visit(page,base,route,label)
        for size in SIZES:setsize(page,size);width(page)
    visit(page,base,'shop','The collection');page.locator('.product-card').first.get_by_role('button',name='Quick view').click()
    expect(page.get_by_role('dialog',name='Product preview')).to_be_visible()
    page.get_by_role('dialog',name='Product preview').get_by_role('button',name='Add to bag').click()
    expect(page.get_by_role('dialog',name='Shopping bag')).to_be_visible()
    page.get_by_role('dialog',name='Shopping bag').get_by_role('button',name='Close').click()
    expect(page.locator('.floating-cart .cart-count')).to_have_text('1')
    page.locator('.product-card').first.get_by_role('button',name='Compare',exact=True).click()
    page.get_by_role('link',name='Compare (1)',exact=True).click();heading(page,'Compare your favourites');width(page)
    visit(page,base,'bag','Your shopping bag');page.locator('input[name=code]').fill('WELCOME10')
    page.locator('[data-form=coupon]').get_by_role('button',name='Apply').click();expect(page.locator('#toast')).to_contain_text('Coupon applied')
    page.get_by_role('link',name='Continue to checkout').click();heading(page,'Checkout')
    for n,v in [('phone','0123456789'),('address','Example street 1'),('city','Test City'),('postalCode','12345'),('country','Test Country')]:
        page.locator('[data-form=place-order] [name='+n+']').fill(v)
    page.once('dialog',lambda d:d.accept());page.get_by_role('button',name='Place order').click();heading(page,'Your orders');expect(page.locator('.order-card').first).to_be_visible()
    visit(page,base,'admin','Access denied')
    admin=browser.new_context(viewport={'width':1440,'height':900});staff=admin.new_page()
    errors=[];staff.on('pageerror',lambda error:errors.append(str(error)))
    visit(staff,base,'login','Welcome back')
    staff.locator('input[name=email]').fill('qa-owner@example.test');staff.locator('input[name=password]').fill(PASSWORD);staff.locator('[data-form=login]').get_by_role('button',name='Sign in',exact=True).click();heading(staff,'Store management')
    for route,label in [('overview','Store overview'),('inventory','Inventory'),('products','Products'),('categories','Categories'),('orders','Orders'),('customers','Customers & staff'),('coupons','Coupons|Promotions'),('notifications','Notifications'),('chat','Concierge conversations'),('activity','Activity log'),('settings','Store settings'),('banners','Banner studio'),('homepage','Homepage layout'),('finance','Finance'),('suppliers','Suppliers'),('returns','Returns'),('tickets','Customer support tickets'),('abandoned','Abandoned shopping bags'),('business','Business configuration'),('payments','Payment methods'),('backup','Catalog backup')]:
        visit(staff,base,'admin/'+route,label)
        for size in SIZES:setsize(staff,size);width(staff)
    setsize(staff,SIZES[0]);visit(staff,base,'admin/orders','Orders')
    emails=staff.locator('.order-card').first.locator('details').filter(has=staff.get_by_text('Order emails',exact=True))
    emails.locator('summary').click()
    expect(emails).to_contain_text('Customer confirmation: Pending')
    expect(emails).to_contain_text('Administrator notification: Pending')
    expect(emails.get_by_role('button',name='Retry customer email')).to_be_visible()
    staff.once('dialog',lambda d:d.accept())
    staff.locator('.order-card').first.get_by_role('button',name='Mark packed').click()
    expect(staff.locator('#toast')).to_contain_text('Customer cancellation is locked')
    expect(staff.locator('.order-card').first.get_by_role('button',name='Mark shipped')).to_be_visible()
    visit(page,base,'orders','Your orders')
    expect(page.locator('.order-card').first).to_contain_text('Packed')
    expect(page.locator('.order-card').first.get_by_role('button',name='Cancel order')).to_have_count(0)
    expect(page.locator('.order-card').first).to_contain_text('Cancellation is no longer available')

    setsize(staff,SIZES[0]);visit(staff,base,'admin/products','Products')
    form=staff.locator('[data-form=admin-product]')
    for n,v in [('name','QA image upload product'),('price','25'),('stock','4'),('description','Disposable browser upload test')]:form.locator('[name='+n+']').fill(v)
    form.locator('[data-media-picker]').set_input_files([str(ROOT/'client/public/images/prod_1.webp'),str(ROOT/'client/public/images/prod_2.webp')])
    expect(form.locator('.media-status')).to_contain_text('Uploaded',timeout=30000)
    expect(form.locator('.media-tile')).to_have_count(2)
    urls=form.locator('input[data-media-url]').input_value().split(', ')
    assert len(urls)==2 and all(staff.request.get(base+x).ok for x in urls)
    form.get_by_role('button',name='Move later').click()
    assert form.locator('input[data-media-url]').input_value().startswith(urls[1])
    form.get_by_role('button',name='Add product',exact=True).click();expect(staff.locator('#toast')).to_contain_text('Product saved',timeout=30000)
    expect(staff.get_by_text('QA image upload product',exact=True)).to_be_visible(timeout=30000)
    visit(staff,base,'admin/homepage','Homepage layout')
    layout=staff.locator('[data-form=homepage-layout]')
    layout.locator('[name=title-new-arrivals]').fill('Fresh arrivals QA')
    layout.locator('[name=enabled-offers]').uncheck()
    layout.locator('[name=limit-new-arrivals]').fill('2')
    layout.get_by_role('button',name='Publish homepage layout').click()
    expect(staff.locator('#toast')).to_contain_text('Homepage layout published')
    visit(staff,base,'admin/banners','Banner studio')
    form=staff.locator('[data-form=banner][data-id=hero1]');form.locator('..').locator('summary').click()
    form.locator('[name=title]').fill('Browser QA banner headline')
    form.locator('[data-media-picker]').set_input_files(str(ROOT/'client/public/images/prod_3.webp'))
    expect(form.locator('.media-status')).to_contain_text('Uploaded',timeout=30000)
    banner_url=form.locator('input[data-media-url]').input_value();assert staff.request.get(base+banner_url).ok
    form.get_by_role('button',name='Save banner').click();expect(staff.locator('#toast')).to_contain_text('Banner published',timeout=30000)
    assert staff.request.get(base+'/api/settings').json()['banners']['hero1']['title']=='Browser QA banner headline'
    print('All admin views, product image upload and reordering, banner upload/save verified; checking customer refresh',flush=True)
    visit(page,base,'home','Browser QA banner headline')
    expect(page.locator('.hero-photo')).to_have_attribute('src',banner_url)
    expect(page.locator('[data-home-section=new-arrivals] h2')).to_have_text('Fresh arrivals QA')
    expect(page.locator('[data-home-section=new-arrivals] .product-card')).to_have_count(2)
    expect(page.locator('[data-home-section=offers]')).to_have_count(0)
    for size in SIZES:setsize(page,size);width(page)
    visit(staff,base,'admin/business','Business configuration')
    form=staff.locator('[data-form=business]')
    form.locator('[name=defaultCurrency]').select_option('PKR')
    form.locator('[name=rate-PKR]').fill('280')
    form.locator('[name=shippingFeePkr]').fill('500')
    form.locator('[name=freeShippingPkr]').fill('')
    form.locator('[name=whatsapp]').fill('03001234567')
    form.locator('[name=whatsappEnabled]').check()
    form.locator('[name=whatsappMessage]').fill('Test support message')
    form.get_by_role('button',name='Save business settings').click()
    expect(staff.locator('#toast')).to_contain_text('Business settings saved')
    visit(staff,base,'admin/products','Products')
    expect(staff.locator('[data-form=admin-product]').get_by_text('Price (PKR)',exact=True)).to_be_visible()
    visit(staff,base,'admin/payments','Payment methods')
    form=staff.locator('[data-form=payment-method][data-id=""]')
    form.locator('[name=label]').fill('QA Local Wallet')
    form.locator('[name=instructions]').fill('QA account details (not a real payment destination)')
    form.locator('[name=enabled]').check()
    form.get_by_role('button',name='Add payment method').click()
    expect(staff.locator('#toast')).to_contain_text('Payment method saved')
    visit(page,base,'shop','The collection')
    expect(page.locator('.product-card .price').first).to_contain_text('PKR')
    whatsapp=page.locator('.floating-whatsapp')
    expect(whatsapp).to_have_attribute('href','https://wa.me/923001234567?text=Test%20support%20message')
    for size in SIZES:
        setsize(page,size);width(page)
        w=whatsapp.bounding_box(); c=page.locator('.floating-cart').bounding_box()
        assert w and c and w['x']+w['width']<c['x'], 'Floating buttons overlap'
    page.locator('.product-card button[data-action=quick-add]').first.click()
    page.get_by_role('dialog',name='Shopping bag').get_by_role('button',name='Close').click()
    expect(page.locator('.floating-cart .cart-count')).to_have_text('1')
    visit(page,base,'checkout','Checkout')
    page.locator('[name=paymentMethod]').select_option(label='QA Local Wallet')
    expect(page.locator('#payment-details')).to_contain_text('QA account details')
    expect(page.locator('#payment-details')).to_contain_text('PKR')
    expect(page.locator('.summary .summary-row').filter(has_text='Shipping')).to_contain_text('500.00')
    expect(page.locator('.summary .summary-row').filter(has_text='Shipping')).to_contain_text('PKR')
    for n,v in [('phone','0123456789'),('address','Example street 1'),('city','Test City'),('postalCode','12345'),('country','Pakistan')]:
        page.locator('[data-form=place-order] [name='+n+']').fill(v)
    page.once('dialog',lambda d:d.accept())
    page.get_by_role('button',name='Place order').click()
    heading(page,'Your orders')
    expect(page.locator('.order-card').first).to_contain_text('QA Local Wallet')
    expect(page.locator('.order-card').first).to_contain_text('PKR')
    page.locator('.order-card').first.get_by_role('link',name='Invoice').click()
    expect(page.locator('.invoice')).to_contain_text('Original payment amount:')
    expect(page.locator('.invoice')).to_contain_text('PKR')
    expect(page.locator('.invoice .summary-row').filter(has_text='Shipping')).to_contain_text('500.00')
    visit(staff,base,'admin/business','Business configuration')
    form=staff.locator('[data-form=business]')
    form.locator('[name=defaultCurrency]').select_option('EUR')
    form.get_by_role('button',name='Save business settings').click()
    expect(staff.locator('#toast')).to_contain_text('Business settings saved')
    visit(staff,base,'admin/products','Products')
    expect(staff.locator('[data-form=admin-product]').get_by_text('Price (EUR)',exact=True)).to_be_visible()
    visit(page,base,'shop','The collection')
    expect(page.locator('.product-card .price').first).to_contain_text('€')
    page.locator('[data-preference=currency]').select_option('PKR')
    expect(page.locator('.product-card .price').first).to_contain_text('PKR')
    page.locator('[data-preference=currency]').select_option('')
    expect(page.locator('.product-card .price').first).to_contain_text('€')
    # The upload and banner were actually written to the disposable local DB and displayed on a separate customer page.
    assert not errors,errors
    admin.close()
    print('Local registration, checkout, all 19 admin views, real multi-image uploads/reordering and customer banner publication: passed',flush=True)
def run(base,live=False):
    with sync_playwright() as p:
        browser=p.chromium.launch(headless=True,**({'executable_path':os.environ['PW_CHROMIUM_EXECUTABLE']} if os.environ.get('PW_CHROMIUM_EXECUTABLE') else {}))
        context=browser.new_context(viewport={'width':1440,'height':900},reduced_motion='reduce')
        page=context.new_page();errors=[]
        page.on('pageerror',lambda error:errors.append(str(error)))
        if live:
            # Wait for this exact release rather than silently testing the previous deployment.
            deadline=time.monotonic()+240
            while True:
                page.goto(base,wait_until='domcontentloaded')
                # Match deployed assets to this checkout, independent of button copy.
                if all(page.request.get(base+'/'+asset).body()==(ROOT/'client'/asset).read_bytes()
                       for asset in ('src/main.js','src/styles.css')):
                    response=page.request.get(base+'/api/storefront')
                    if response.ok and response.json().get('user') is None:break
                if time.monotonic()>deadline:raise RuntimeError('Vercel has not served the expected storefront assets and API')
                time.sleep(8)
            assert page.request.get(base+'/api/health').json()['status']=='online'
        check_guest(page,base,live)
        if not live:check_local(page,base,browser);check_receipt(browser)
        assert not errors,errors
        browser.close()
def main():
    args=argparse.ArgumentParser();args.add_argument('--live');options=args.parse_args()
    if options.live:run(options.live.rstrip('/'),True);return
    with tempfile.TemporaryDirectory(prefix='xervali-browser41-') as directory:
        with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
        env=dict(os.environ,NODE_ENV='development',DATA_FILE=str(Path(directory)/'db.sqlite'),PORT=str(port),HOST='127.0.0.1',PUBLIC_ORIGIN='',COD_ENABLED='true',STRIPE_SECRET_KEY='',STRIPE_WEBHOOK_SECRET='',GOOGLE_CLIENT_ID='',RESEND_API_KEY='',RESET_FROM_EMAIL='',APP_ENCRYPTION_KEY='',TAX_RATE_BPS='0',OWNER_PASSWORD=PASSWORD,VERCEL='0',SUPABASE_URL='',SUPABASE_SECRET_KEY='')
        proc=subprocess.Popen(['node','-e',"const {server,cfg}=require('./client/api_server/server').createApp({ownerEmail:'qa-owner@example.test'});server.listen(cfg.port,cfg.host)"],cwd=ROOT,env=env)
        try:
            base=f'http://127.0.0.1:{port}'
            for _ in range(60):
                try:
                    if urllib.request.urlopen(base+'/api/health',timeout=1).status==200:break
                except OSError:time.sleep(.2)
            else:raise RuntimeError('Local server failed')
            run(base)
        finally:proc.terminate();proc.wait(timeout=10)
if __name__=='__main__':main()
