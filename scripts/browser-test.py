"""Optional real Chromium E2E test. Isolated temporary DB; never external payment/email.
Install: python -m pip install playwright; python -m playwright install chromium
Run: python scripts/browser-test.py  (from project root)
"""
import os, re, socket, subprocess, tempfile, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parent.parent
PASSWORD="BrowserTest-Only-42!"
def check_width(page, width):
    actual=page.evaluate("document.documentElement.scrollWidth")
    assert actual<=width+1, f"Horizontal page overflow: {actual}>{width}"
def heading(page,text):
    expect(page.get_by_role("heading",name=re.compile(text)).first).to_be_visible()
def fill(page,label,value):
    page.get_by_label(label,exact=True).fill(value)
def visit(page,base,route):
    page.goto(base+"/#"+route)
    page.locator("main").wait_for()
def run(base):
    artifact=ROOT/"test-artifacts";artifact.mkdir(exist_ok=True)
    errors=[]
    with sync_playwright() as p:
        opts={"headless":True}
        if os.environ.get("CHROMIUM_PATH"):opts["executable_path"]=os.environ["CHROMIUM_PATH"]
        browser=p.chromium.launch(**opts)
        customer=browser.new_context(viewport={"width":1440,"height":960})
        page=customer.new_page()
        page.on("pageerror",lambda error:errors.append(str(error)))
        visit(page,base,"home");heading(page,"Objects of")
        check_width(page,1440);page.screenshot(path=artifact/"desktop-home.png",full_page=True)
        for width,height in [(768,1024),(390,844),(360,800)]:
            page.set_viewport_size({"width":width,"height":height});check_width(page,width)
            page.screenshot(path=artifact/f"home-{width}.png",full_page=True)
        visit(page,base,"shop");heading(page,"The collection")
        expect(page.locator(".product-card")).to_have_count(8)
        page.locator("input[name=search]").fill("chronograph");page.get_by_role("button",name="Apply filters").click()
        expect(page.locator(".product-card")).to_have_count(1)
        page.locator(".product-card h3 a").click();heading(page,"Chronograph")
        page.get_by_role("button",name="Add to bag").click()
        expect(page.locator("#toast")).to_contain_text("Shopping bag updated")
        visit(page,base,"bag");heading(page,"Your shopping bag")
        fill(page,"Quantity","2");page.get_by_role("button",name="Update").click();expect(page.locator(".summary")).to_contain_text("$2,500.00")
        fill(page,"Promo code","WELCOME10");page.get_by_role("button",name="Apply",exact=True).click();expect(page.locator(".summary")).to_contain_text("$2,250.00")
        visit(page,base,"register");heading(page,"Create an account")
        fill(page,"Full name","Browser Customer");fill(page,"Email address","customer@browser.test");fill(page,"Password",PASSWORD)
        page.locator("input[name=confirmPassword]").fill(PASSWORD);page.get_by_role("button",name="Create account").click();expect(page.locator(".store-home")).to_be_visible();expect(page.locator("#toast")).to_contain_text("Account created successfully")
        visit(page,base,"product/prod_1");page.get_by_role("button",name="Save to wishlist",exact=True).click()
        visit(page,base,"wishlist");expect(page.locator(".product-card")).to_have_count(1)
        # Coupon is intentionally re-applied after full-page navigation.
        visit(page,base,"bag");fill(page,"Promo code","WELCOME10");page.get_by_role("button",name="Apply",exact=True).click();expect(page.locator(".summary")).to_contain_text("$2,250.00")
        page.get_by_role("link",name="Continue to checkout").click();heading(page,"Checkout")
        fill(page,"Phone number","00000000");fill(page,"Street address","1 Test Street");fill(page,"City","Test City");fill(page,"Postal code","12345");fill(page,"Country","Test Country")
        page.get_by_role("button",name="Place order").click();heading(page,"Your orders");expect(page.locator(".order-card")).to_contain_text("Unpaid");expect(page.locator(".order-card")).to_contain_text("$2,250.00")
        check_width(page,360);page.screenshot(path=artifact/"mobile-orders.png",full_page=True)
        visit(page,base,"concierge");fill(page,"Your message","Browser test inquiry");page.get_by_role("button",name="Send message").click();expect(page.locator(".message")).to_contain_text("Browser test inquiry")
        visit(page,base,"admin");heading(page,"Access denied")
        admin=browser.new_context(viewport={"width":1440,"height":960});staff=admin.new_page()
        staff.on("pageerror",lambda error:errors.append(str(error)))
        visit(staff,base,"login");fill(staff,"Email address","syedismail12570@gmail.com");fill(staff,"Password",PASSWORD);staff.get_by_role("button",name="Sign in",exact=True).click();heading(staff,"Store management")
        for route,text in [("products","Products"),("categories","Categories"),("coupons","Coupons"),("customers","Customers & staff"),("notifications","Notifications"),("chat","Concierge conversations"),("settings","Store settings")]:
            visit(staff,base,"admin/"+route);heading(staff,text)
        visit(staff,base,"admin/orders");fill(staff,"Tracking number","BROWSERTRACK");staff.get_by_role("button",name="Mark shipped").click();expect(staff.locator(".order-card")).to_contain_text("BROWSERTRACK")
        staff.get_by_role("button",name="Mark delivered").click();expect(staff.locator(".order-card")).to_contain_text("Delivered")
        staff.once("dialog",lambda dialog:dialog.accept());staff.get_by_role("button",name="Confirm cash received").click();expect(staff.locator(".status.paid")).to_be_visible()
        staff.get_by_role("button",name="Issue serial code").click();expect(staff.locator(".order-card")).to_contain_text("Authenticity code")
        visit(staff,base,"admin");staff.screenshot(path=artifact/"desktop-admin.png",full_page=True)
        staff.set_viewport_size({"width":390,"height":844});check_width(staff,390)
        visit(staff,base,"admin/products");check_width(staff,390)
        assert not errors, errors
        browser.close()
        print("Browser E2E passed: desktop/tablet/mobile, search, bag, coupon, registration, checkout, wishlist, concierge, access control and admin order workflows.")
def main():
    # Run against a fresh local DB and explicit test admin, not the user's production data.
    with tempfile.TemporaryDirectory(prefix="xervali-browser-") as directory:
        with socket.socket() as sock:
            sock.bind(("127.0.0.1",0));port=sock.getsockname()[1]
        env=dict(os.environ,NODE_ENV="development",DATA_FILE=str(Path(directory)/"store.sqlite"),PORT=str(port),HOST="127.0.0.1",PUBLIC_ORIGIN="",COD_ENABLED="true",STRIPE_SECRET_KEY="",STRIPE_WEBHOOK_SECRET="",GOOGLE_CLIENT_ID="",RESEND_API_KEY="",RESET_FROM_EMAIL="",APP_ENCRYPTION_KEY="",TAX_RATE_BPS="0",OWNER_PASSWORD=PASSWORD,VERCEL="0",SUPABASE_URL="",SUPABASE_SECRET_KEY="")
        proc=subprocess.Popen(["node","client/api_server/server.js"],cwd=ROOT,env=env)
        try:
            base=f"http://127.0.0.1:{port}"
            for _ in range(40):
                try:
                    with urllib.request.urlopen(base+"/api/health",timeout=1) as r:
                        if r.status==200:break
                except OSError:time.sleep(.15)
            else:raise RuntimeError("Store did not start")
            run(base)
        finally:
            proc.terminate();proc.wait(timeout=10)
if __name__=="__main__":main()
