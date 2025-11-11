import { Injectable } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { print } from 'pdf-to-printer';
import * as fs from 'fs';
import { join } from 'path';
import * as PDFDocument from 'pdfkit';
import * as dotenv from 'dotenv';
import { printer as ThermalPrinter, PrinterTypes } from 'node-thermal-printer';
import { SerialPort } from 'serialport';

dotenv.config();

@Injectable()
export class PrintService {
  private readonly API_URL = process.env.BEST_URL;
  private readonly TOKEN =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOjEsIm5hbWUiOiJBZG1pbiIsInJvbGUiOiJhZG1pbiIsImlhdCI6MTc1NzUwODc4MSwiZXhwIjoxNzU3NTk1MTgxfQ.WMtgua3T6eoJvTLQjCG5Q_BgKQMCtsU8f86E9Ai0GA8';

  constructor(private readonly http: HttpService) {}

  // === OSHXONA CHEKI ===
  async printKitchenOrder(order: any): Promise<string> {
    const pdfPath = join(process.cwd(), `kitchen-order-${order.id}.pdf`);

    if (!order.items || !Array.isArray(order.items)) {
      return 'Buyurtma ichida itemlar yo‘q!';
    }

    const itemsToPrint = order.items.filter(
      (item) => !item.isPrinted && item.status !== 'canceled'
    );
    const canceledItems = order.items.filter(
      (item) => !item.isPrinted && item.status === 'canceled'
    );

    if (itemsToPrint.length === 0 && canceledItems.length === 0) {
      return 'Yangi ham, bekor qilingan ham taom yo‘q.';
    }

    await this.generateKitchenPDF(pdfPath, order, itemsToPrint, canceledItems);
    await print(pdfPath, { printer: process.env.CHEK_PRINTER });
    fs.unlinkSync(pdfPath);

    // API update
    const printedItems = [...itemsToPrint, ...canceledItems];
    for (const item of printedItems) {
      try {
        await this.http.put(
          `${this.API_URL}/order-items/${item.id}`,
          { isPrinted: true },
          { headers: { Authorization: `Bearer ${this.TOKEN}` } }
        ).toPromise();
      } catch (err: any) {
        console.error(`Item #${item.id} update bo‘lmadi:`, err.message);
      }
    }

    return 'Oshxona uchun buyurtma chiqarildi!';
  }

  private async generateKitchenPDF(pdfPath: string, order: any, itemsToPrint: any[], canceledItems: any[]) {
    return new Promise<void>((resolve, reject) => {
      const doc = new PDFDocument({
        size: [148, 300],
        margins: { top: 10, left: 8, right: 8, bottom: 10 },
      });

      const fontPath = 'C:\\Windows\\Fonts\\arialbd.ttf';
      doc.font(fontPath);

      const stream = fs.createWriteStream(pdfPath);
      doc.pipe(stream);

      doc.fontSize(12).text('OSHXONA CHEKI', { align: 'center' });
      doc.moveDown(0.3);
      doc.fontSize(9).text(`Stol: ${order.table?.table_number || '-'} (${order.table?.location || '-'})`);
      doc.text(`Ofitsiant: ${order.user?.name || 'Nomaʼlum'}`);
      doc.text(`Vaqt: ${new Date(order.createdAt).toLocaleTimeString()}`);
      doc.moveDown(0.2);
      doc.moveTo(5, doc.y).lineTo(155, doc.y).stroke();

      const unitLabels: Record<string, string> = { piece: 'ta', kg: 'kg', gr: 'gr', liter: 'litr' };
      const formatQuantity = (qty: any) => {
        const num = Number(qty);
        return isNaN(num) ? qty : (Number.isInteger(num) ? num.toString() : num.toFixed(2));
      };

      if (itemsToPrint.length > 0) {
        doc.moveDown(0.4).fontSize(10).text('YANGI BUYURTMALAR:', { underline: true });
        itemsToPrint.forEach((item) => {
          const unit = unitLabels[item.product.unitType] || '';
          const qty = formatQuantity(item.quantity);
          doc.fontSize(10).text(`${qty} ${unit}  ${item.product?.name || 'Noma’lum'}`);
        });
      }

      if (canceledItems.length > 0) {
        doc.moveDown(0.4).fontSize(10).text('BEKOR QILINGAN:', { underline: true });
        canceledItems.forEach((item) => {
          const unit = unitLabels[item.product.unitType] || '';
          const qty = formatQuantity(item.quantity);
          doc.fontSize(10).text(`- ${qty} ${unit}  ${item.product?.name || 'Noma’lum'}`);
        });
      }

      doc.moveDown(0.5);
      doc.fontSize(8).text('--------------------------------------', { align: 'center' });
      doc.text('WAW FOOD', { align: 'center' });

      doc.end();
      stream.on('finish', () => resolve());
      stream.on('error', (err) => reject(err));
    });
  }

  // === MIJOZ CHEKI + SEYF OCHISH ===
  async printCustomerCheckSocket(check: any): Promise<string> {
    const fileSafeName = check.user?.name?.replace(/\s+/g, "_") || `order-${check.orderId}`;
    const pdfPath = join(process.cwd(), `customer-check-${fileSafeName}.pdf`);

    // 1. PDF yaratish
    await this.generateCustomerPDF(pdfPath, check);

    // 2. PDF chiqarish
    await print(pdfPath, { printer: process.env.CHEK_PRINTER });
    fs.unlinkSync(pdfPath);

    // 3. SEYF OCHISH
    try {
      await this.openCashDrawer();
      console.log('Seyf ochildi!');
    } catch (error) {
      console.warn('Seyf ochilmadi:', error.message);
    }

    return 'Mijoz uchun chek chiqarildi va seyf ochildi!';
  }

  private async generateCustomerPDF(pdfPath: string, check: any) {
    return new Promise<void>((resolve, reject) => {
      const pageHeight = 240 + check.items.length * 18;
      const doc = new PDFDocument({
        size: [148, pageHeight],
        margins: { top: 10, left: 0, right: 8, bottom: 10 },
      });

      const fontPath = "C:\\Windows\\Fonts\\arialbd.ttf";
      doc.font(fontPath);

      const stream = fs.createWriteStream(pdfPath);
      doc.pipe(stream);

      // Sarlavha
      doc.fontSize(13).text("WAW FOOD", { align: "center" }).moveDown(0.2);
      doc.fontSize(9).text("Mijoz uchun chek", { align: "center" }).moveDown(0.3);
      doc.moveTo(5, doc.y).lineTo(143, doc.y).stroke();

      // Ma'lumotlar
      doc.fontSize(8);
      doc.text(`Stol: ${check.table}`);
      doc.text(`Ofitsiant: ${check.paidByName || "Nomaʼlum"}`);
      doc.text(`Vaqt: ${new Date(check.orderTime).toLocaleTimeString()}`);
      doc.moveDown(0.2);
      doc.moveTo(5, doc.y).lineTo(143, doc.y).stroke();

      // Mahsulotlarni birlashtirish
      const mergedItems: Record<string, any> = {};
      check.items.forEach((item: any) => {
        const key = `${item.productName}-${item.unitType}`;
        if (!mergedItems[key]) mergedItems[key] = { ...item };
        else {
          mergedItems[key].quantity += item.quantity;
          mergedItems[key].total += item.total;
        }
      });

      const unitLabels: Record<string, string> = { piece: "ta", kg: "kg", gr: "gr", liter: "litr" };

      // Jadval sarlavhalari
      doc.moveDown(0.3);
      const headerY = doc.y;
      doc.fontSize(8);
      doc.text("Mahsulot", 0, headerY);
      doc.text("Miqdor", 70, headerY, { width: 30, align: "right" });
      doc.text("Jami", 105, headerY, { width: 35, align: "right" });
      doc.moveDown(0.3);
      doc.moveTo(0, doc.y).lineTo(143, doc.y).stroke();

      // Har bir item
      Object.values(mergedItems).forEach((item: any) => {
        const unit = unitLabels[item.unitType] || item.unitType || "";
        const quantity = `${item.quantity} ${unit}`;
        const total = `${item.total.toLocaleString()} so'm`;

        const y = doc.y + 1;
        doc.fontSize(8).text(item.productName, 0, y, { width: 70 });
        doc.text(quantity, 70, y, { width: 30, align: "right" });
        doc.text(total, 105, y, { width: 38, align: "right" });
        doc.moveDown(0.25);
        doc.moveTo(0, doc.y).lineTo(143, doc.y).stroke();
      });

      // Umumiy hisob
      const addRow = (label: string, value: string | number, bold = false) => {
        const y = doc.y + 1;
        doc.fontSize(bold ? 9 : 8).font(fontPath)
          .text(label, 5, y, { width: 70, align: "left" });
        doc.text(value.toString(), 75, y, { width: 65, align: "right" });
        doc.moveDown(0.25);
      };

      addRow("Umumiy:", `${check.totalAmount} so'm`);
      if (check.serviceFee) addRow("Xizmat haqi:", `${check.serviceFee} so'm`);
      doc.moveTo(5, doc.y).lineTo(143, doc.y).stroke();
      addRow("JAMI:", `${check.paidAmount} so'm`, true);

      // Rahmat
      doc.moveDown(0.4);
      doc.fontSize(8).text("------------------------------", { align: "center" });
      doc.fontSize(8).text("Rahmat! Yana kutib qolamiz!", { align: "center" });
      doc.moveDown(0.2);
      doc.fontSize(7).text("WAW FOOD — tez, sifatli va mazali!", { align: "center" });

      doc.end();
      stream.on('finish', () => resolve());
      stream.on('error', (err) => reject(err));
    });
  }

  // === MINI SEYF OCHISH ===
  private async openCashDrawer(): Promise<void> {
    const COM_PORT = process.env.PRINTER_COM_PORT || 'COM3';
    const BAUD_RATE = 9600;

    return new Promise((resolve, reject) => {
      const port = new SerialPort({
        path: COM_PORT,
        baudRate: BAUD_RATE,
        dataBits: 8,
        parity: 'none',
        stopBits: 1,
      });

      port.on('open', async () => {
        try {
          const printer = new ThermalPrinter({
            type: PrinterTypes.EPSON,
            interface: COM_PORT,
          });

          printer.openCashDrawer(); // Seyf ochish komandasi
          const buffer = await printer.execute();

          port.write(buffer, (err) => {
            if (err) {
              port.close();
              return reject(err);
            }
            setTimeout(() => {
              port.close();
              resolve();
            }, 800);
          });
        } catch (error) {
          port.close();
          reject(error);
        }
      });

      port.on('error', (err) => {
        reject(new Error(`COM port xatosi: ${err.message}`));
      });
    });
  }
}